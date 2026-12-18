#!/usr/bin/env python3
"""
ado.py — the single Azure DevOps integration point.

The whole loop (poll -> work item -> PR -> merge -> closing) goes through here. No
other script talks to the ADO API.

Subcommands:
  poll                     Finds ai-ready work items and triggers the worker pipeline
  next [--peek]            Selects (and claims) the next item; JSON or NONE
  list                     Lists work items as JSON (the pick-an-issue menu); claims nothing
  claim <ID>               Claims one item (ai-ready -> ai-working), for the direct paths
  fetch <ID>               Downloads a work item and writes ISSUE.md
  resolve <ID>             Resolves a work item's Azure Repo (--all: every repo, if the
                           item is an integration one declaring Target-Repos:)
  projects                 Lists the projects the loop may act in (--all: the org's)
  repos                    Lists the watched repos (hunter)
  git-setup                Configures the git credential for dev.azure.com
  clone-url <repo>         Prints the authenticated clone URL (contains the PAT)
  create-repo              Creates a new Git repository in the project
  policy-ensure            Ensures the human-approval gate (min-approvers branch policy)
  pr                       Creates a Pull Request (links and transitions the work item)
  pr-list                  Lists the project's active PRs
  pr-approve               Votes on a PR (approve / reject)
  pr-complete              Completes (merges) a PR, or turns on auto-complete
  pr-triage                Acts on the human votes: merges approved, requeues rejected
  comment <ID>             Comments on a work item
  finish <ID>              Closes out the item (final state + drops the queue tags)
  fail <ID>                Marks a failure (drops ai-working, comments the reason)
  bug                      Creates a bug/enhancement work item, deduped by fingerprint

Environment variables (read from the environment or from .env at the orchestrator root):
  ADO_PAT        Azure DevOps Personal Access Token  (optional when the machine already
                 has access: git credential helper, az login, SYSTEM_ACCESSTOKEN — see ado_auth.py)
  ADO_ORG        Organization, e.g. finperiti                   (required)
  ADO_PROJECT    Primary project, e.g. employees                (required)
  ADO_PROJECTS   Every project the loop may act in, `;` or `,` separated (not spaces —
                 a project name can contain them). Default: ADO_PROJECT alone. The
                 board queries, the repo list and the PR triage cover all of them.
  LOOP_PROJECTS  Project scope for one session, the same shape — a subset of
                 ADO_PROJECTS, set by `cycle.ps1`'s project menu. Nothing outside it is
                 read or written.
  ADO_PIPELINE_ID    orchestrator-work pipeline id              (poll only)
  ADO_PIPELINE_REF   Pipeline branch (default: main)
  READY_TAG / WORKING_TAG / FAILED_TAG    default: ai-ready / ai-working / ai-failed
  REVIEW_TAG     Tag on an item waiting for review          (default: ai-in-review)
  ADO_AUTO_COMPLETE   0 disables auto-complete on `pr`      (default: on)
  AI_AUTONOMY    Set to 1 to make work-issue auto-approve and merge its own PRs
                 (requires policy-ensure --autonomous on the target branch first)
  LOOP_REPOS     Repo scope for the whole session: the `next`/`poll` queue, the PR triage
                 and the hunter's filings are limited to these Azure Repo URLs (separated
                 by `;`, `,` or spaces). `cycle.ps1` sets it from its repo menu.
  WORKING_STATE  State applied when an item is claimed (default: the type's own
                 `InProgress` state — `In progress` for a Bug, `Doing` for a Task)
  DONE_STATE     Final state applied by `finish` (default: the type's own `Completed`
                 state — `Completed` here, `Closed` in Agile)
  READY_STATE    State an item goes back to when a rejected PR requeues it (default: the
                 type's own `Proposed` state — `New`)
  WORK_ITEM_TYPE Type created by the hunter (default: tries Bug, Issue, Task)

Example:
  scripts/ado next --peek
"""
import argparse
import base64
import html
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

API = "7.1"
API_PREVIEW_COMMENTS = "7.1-preview.3"


# ─── .env / credentials ─────────────────────────────────────────────────────

def root_dir():
    return os.environ.get("ORCHESTRATOR_ROOT") or os.path.dirname(
        os.path.dirname(os.path.abspath(__file__)))


def load_env():
    """Fills the environment from the root .env (without overwriting what exists)."""
    path = os.path.join(root_dir(), ".env")
    if not os.path.exists(path):
        return
    try:
        with open(path, encoding="utf-8-sig") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k, v = k.strip(), v.strip().strip('"').strip("'")
                if k and v and not os.environ.get(k):
                    os.environ[k] = v
    except OSError:
        pass


def creds():
    """(pat, org, primary project). The primary is one of several: see `configured_projects`.

    `ADO_PROJECT` stays the primary — the pipelines' variable group and every path that
    needs a single project read it — but a machine set up for several projects may declare
    only `ADO_PROJECTS`, in which case the first one is the primary."""
    load_env()
    pat = os.environ.get("ADO_PAT")
    org = os.environ.get("ADO_ORG")
    proj = (os.environ.get("ADO_PROJECT") or "").strip()
    if not proj:
        listed = _split_projects(os.environ.get("ADO_PROJECTS"))
        proj = listed[0] if listed else None
    tried = []
    if not pat and org:
        pat, tried = _existing_access(org)
    missing = [k for k, v in (("ADO_PAT", pat), ("ADO_ORG", org),
                              ("ADO_PROJECT (or ADO_PROJECTS)", proj)) if not v]
    if missing:
        sys.exit(_missing_msg(missing, tried))
    return pat, org, proj


def creds_org():
    """(pat, org) — for the organization-level calls that have no project yet.

    `projects --all` is the one that matters: setup runs it to show you what there is to
    choose from, and demanding ADO_PROJECT there would mean you had to already know the
    answer to the question being asked."""
    load_env()
    pat = os.environ.get("ADO_PAT")
    org = os.environ.get("ADO_ORG")
    tried = []
    if not pat and org:
        pat, tried = _existing_access(org)
    missing = [k for k, v in (("ADO_PAT", pat), ("ADO_ORG", org)) if not v]
    if missing:
        sys.exit(_missing_msg(missing, tried))
    return pat, org


# ─── Projects (the ones this loop may act in, and this session's scope) ──────

# A project name is a path segment in every URL below, and it is spliced into WIQL and into
# shell/vso command lines further out. These are the characters Azure DevOps itself refuses
# in a project name, plus the two list separators (a name carrying one could never be
# written down in ADO_PROJECTS) and the control characters.
_PROJECT_UNSAFE_RE = re.compile(r"[/\\:*?\"<>|;,`$&(){}'\x00-\x1f]")


def _split_projects(raw):
    """Project names from a `;`/`,` separated list, in order, blanks dropped.

    Deliberately NOT split on whitespace, unlike `LOOP_REPOS`: a repo scope holds URLs,
    where a space is percent-encoded, but a project name legitimately contains spaces
    ("AI Agents"). Splitting there would turn one real project into two that do not
    exist — and the queue would then quietly read from neither.

    An unexpanded Azure Pipelines macro reads as "not set". `ADO_PROJECTS: $(ADO_PROJECTS)`
    in a pipeline whose variable group does not define it arrives here verbatim, and taking
    that literally would refuse to start a run that is perfectly well configured for the
    single project it always used."""
    raw = (raw or "").strip()
    if re.fullmatch(r"\$\([A-Za-z_][A-Za-z0-9_.]*\)", raw):
        return []
    return [p.strip() for p in re.split(r"[;,]", raw) if p.strip()]


def _valid_project(name):
    return bool(name) and not _PROJECT_UNSAFE_RE.search(name)


def _dedupe_projects(names):
    """Case-insensitive dedupe that keeps the first spelling and the order given."""
    out, seen = [], set()
    for n in names:
        n = (n or "").strip()
        if not n or n.lower() in seen:
            continue
        seen.add(n.lower())
        out.append(n)
    return out


def configured_projects(default=None):
    """Every project this machine may act in, primary first.

    `ADO_PROJECT` (or `default`, which is what `creds()` resolved) always leads, then
    whatever `ADO_PROJECTS` adds. One project configured is the old single-project setup,
    unchanged: every list below then has exactly one entry and every loop over it runs
    once."""
    names = _dedupe_projects([default, os.environ.get("ADO_PROJECT")]
                             + _split_projects(os.environ.get("ADO_PROJECTS")))
    bad = [n for n in names if not _valid_project(n)]
    if bad:
        sys.exit(f"ADO_PROJECTS: {', '.join(repr(b) for b in bad)} is not a usable project "
                 f"name (it contains a character Azure DevOps does not allow in one). "
                 f"List the projects separated by ';' or ','.")
    return names


def scoped_projects(explicit=None, default=None):
    """The projects this session works in: `--project`, else `LOOP_PROJECTS`, else all.

    Ordered and never empty — the order is the order the queue is served in, so the first
    project in scope is asked for work first. Unlike the repo scope, a name here must be
    one of the configured projects: `LOOP_PROJECTS` narrows the setup's list, it cannot
    reach past it. A typo would otherwise send the queue to a project that does not exist
    and report an empty board, which reads exactly like "no work to do"."""
    allowed = configured_projects(default)
    raw = _arg_list(explicit)
    if not raw:
        raw = _split_projects(os.environ.get("LOOP_PROJECTS"))
    else:
        raw = [p for chunk in raw for p in _split_projects(chunk)]
    if not raw:
        return allowed
    picked = []
    for name in raw:
        hit = next((a for a in allowed if a.lower() == name.lower()), None)
        if not hit:
            sys.exit(f"Project scope: '{name}' is not one of the projects this loop is set "
                     f"up for ({', '.join(allowed)}). Add it to ADO_PROJECTS in "
                     f"{os.path.join(root_dir(), '.env')} (or run setup.ps1) before a "
                     f"session can work in it.")
        picked.append(hit)
    return _dedupe_projects(picked)


def project_in_scope(name, scope):
    """True when `name` is one of `scope` (case-insensitively). No scope means no limit."""
    if not scope:
        return True
    return (name or "").lower() in {s.lower() for s in scope}


def project_of(url):
    """The project an Azure Repo URL belongs to, or '' if it isn't one.

    Both URL shapes carry it in the segment right before `/_git/`
    (`dev.azure.com/<org>/<project>/_git/<repo>` and
    `<org>.visualstudio.com/<project>/_git/<repo>`), which is what lets every repo-scoped
    command work out its own project instead of assuming the primary one."""
    norm = _norm_repo(url)
    if not norm:
        return ""
    m = re.search(r"/([^/]+)/_git/", norm)
    return urllib.parse.unquote(m.group(1)) if m else ""


def project_for_arg(repo, default, explicit=None, cmd=""):
    """The project a repo-scoped command has to work in.

    Every command that is handed a repository works in *that repository's* project, not in
    the primary one: with several projects configured, assuming the primary would aim the
    PR (or the policy, or the bug) at the wrong project — usually as a confusing 404, and
    at worst at a same-named repo in the other project.

    A full URL carries the project. A bare repository name — which `repo-init`,
    `policy-ensure` and `clone-url` accept — does not, so `--project` answers it, and with
    nothing given the session's own project does, which is the single-project behaviour
    unchanged."""
    scope = scoped_projects(explicit, default=default)
    named = project_of(repo)
    if named:
        if not project_in_scope(named, scope):
            sys.exit(f"{cmd + ': ' if cmd else ''}{repo} is in project '{named}', which is "
                     f"outside this session's project scope ({', '.join(scope)}). "
                     f"Nothing was touched.")
        return named
    return default if project_in_scope(default, scope) else scope[0]


def _arg_list(value):
    """A repeatable CLI flag as a list of strings.

    argparse always hands `action='append'` a list, so the other shapes are the callers
    that build their own namespace (a stub in the tests, a subcommand that has no such
    flag): anything that is not a string or a list of them means "nothing was asked for"."""
    if not value:
        return []
    if isinstance(value, str):
        return [value]
    if isinstance(value, (list, tuple, set)):
        return [v for v in value if isinstance(v, str) and v.strip()]
    return []


# ─── HTTP ────────────────────────────────────────────────────────────────────

def _auth(pat):
    # `pat` is either a PAT, or a ready Authorization value ("Basic …"/"Bearer …") found by
    # ado_auth.discover() among the credentials this machine already has.
    if pat.startswith(("Basic ", "Bearer ")):
        return pat
    return "Basic " + base64.b64encode(f":{pat}".encode()).decode()


def _existing_access(org):
    """Authorization value from a credential the machine already has (no PAT), or None.

    Returns (value, why_not): `why_not` lists what was tried when nothing worked."""
    if not org:
        return None, []
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    try:
        import ado_auth
    except ImportError:
        return None, ["ado_auth.py not found next to ado.py"]
    header, source, extra = ado_auth.discover(org)
    if header:
        os.environ["ADO_AUTH_SOURCE"] = source      # for git-setup / clone-url; no secret
        return header, []
    return None, extra


def _missing_msg(missing, tried):
    msg = (f"Missing environment variables: {', '.join(missing)}.\n"
           f"Set them in the environment or in {os.path.join(root_dir(), '.env')} "
           f"(see .env.example).")
    if tried:
        msg += ("\nNo existing Azure DevOps access was found either (tried: "
                + "; ".join(tried) + "). Sign in once with Git Credential Manager "
                "(a git fetch/push to this org) or `az login`, or set ADO_PAT.")
    return msg


def _url(org, project, path, ver=API):
    base = f"https://dev.azure.com/{org}/{urllib.parse.quote(project)}/_apis"
    sep = "&" if "?" in path else "?"
    return f"{base}/{path}{sep}api-version={ver}"


def _org_url(org, path, ver=API):
    sep = "&" if "?" in path else "?"
    return f"https://dev.azure.com/{org}/_apis/{path}{sep}api-version={ver}"


def _req(method, url, pat, body=None, ct="application/json"):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        url, data=data, method=method,
        headers={"Authorization": _auth(pat), "Content-Type": ct,
                 "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:800]
        raise RuntimeError(f"ADO {method} {url}: HTTP {e.code} — {detail}")
    except urllib.error.URLError as e:
        raise RuntimeError(f"ADO {method} {url}: network failure — {e.reason}")


def get(pat, org, proj, path, ver=API):
    return _req("GET", _url(org, proj, path, ver), pat)


def post(pat, org, proj, path, body, ver=API, ct="application/json"):
    return _req("POST", _url(org, proj, path, ver), pat, body=body, ct=ct)


def patch(pat, org, proj, path, body, ver=API, ct="application/json-patch+json"):
    return _req("PATCH", _url(org, proj, path, ver), pat, body=body, ct=ct)


def whoami(pat, org):
    """The PAT's user/identity id — needed to vote on and auto-complete PRs."""
    data = _req("GET", _org_url(org, "connectionData", ver="7.1-preview"), pat)
    user = data.get("authenticatedUser") or {}
    if not user.get("id"):
        raise RuntimeError("Could not identify the PAT's user (connectionData).")
    return user["id"]


# ─── Work Items ──────────────────────────────────────────────────────────────

WI_FIELDS = (
    "System.Id,System.Title,System.Description,System.Tags,System.AreaPath,"
    "System.State,System.WorkItemType,Microsoft.VSTS.TCM.ReproSteps"
)

CLOSED_STATES = ("Closed", "Resolved", "Done", "Removed", "Completed")
DONE_STATE_CANDIDATES = ("Done", "Closed", "Resolved", "Completed")
# Fallback only — the item's own type is asked which state means "in progress" first.
# The name is process-specific, and even inside one project it varies per type: this one
# has `In progress` (Bug/Issue/Feature/Epic) and `Doing` (Task).
WORKING_STATE_CANDIDATES = ("In progress", "Doing", "Active", "In Progress", "Committed")
# Fallback for the way back out of a done state (a rejected PR). Same rule: the type's own
# `Proposed` state wins, this list only covers a failed read.
REOPEN_STATE_CANDIDATES = ("New", "To Do", "Todo", "Proposed", "Active", "In progress")


def wi_get(pat, org, proj, wi_id):
    return get(pat, org, proj, f"wit/workitems/{wi_id}?$expand=all")


def wi_locate(pat, org, wi_id, default_proj, scope=None):
    """(project, work item) for an id, wherever in the organization it lives.

    Work item ids are unique across the whole organization, so the id alone says nothing
    about which project owns the item — and with several projects configured, `/work-issue
    ADO-42` can name an item in any of them. The organization-level read answers both
    questions in one request: it returns the item and, in `System.TeamProject`, the project
    every follow-up call (comments, states, the item's web URL) has to be aimed at.

    Falls back to the primary project's own read when that route is refused, and to
    `default_proj` when the field is missing, so a single-project setup behaves exactly as
    it did before this existed."""
    try:
        wi = _req("GET", _org_url(org, f"wit/workitems/{wi_id}?$expand=all"), pat)
    except RuntimeError:
        wi = wi_get(pat, org, default_proj, wi_id)
    proj = (wi_f(wi).get("System.TeamProject") or "").strip() or default_proj
    if not project_in_scope(proj, scope):
        sys.exit(f"ADO-{wi_id} is in project '{proj}', which is outside this session's "
                 f"project scope ({', '.join(scope)}). Nothing was touched.")
    return proj, wi


def wi_batch(pat, org, proj, ids):
    if not ids:
        return []
    out = []
    for i in range(0, len(ids), 200):          # the API batch is capped at 200
        chunk = ",".join(str(x) for x in ids[i:i + 200])
        out += get(pat, org, proj,
                   f"wit/workitems?ids={chunk}&fields={WI_FIELDS}").get("value") or []
    return out


def wi_query(pat, org, proj, wiql, top=50):
    result = post(pat, org, proj, f"wit/wiql?$top={top}", {"query": wiql})
    ids = [w["id"] for w in (result.get("workItems") or [])]
    return wi_batch(pat, org, proj, ids)


def wi_id(wi):
    return f"ADO-{wi.get('id', '?')}"


def wi_f(wi):
    return wi.get("fields") or {}


def wi_url(wi_id_num, org, proj):
    return (f"https://dev.azure.com/{org}/{urllib.parse.quote(proj)}"
            f"/_workitems/edit/{wi_id_num}")


def parse_id(raw):
    """'ADO-42', 'AB#42', '#42' or '42' -> 42."""
    if raw is None:
        sys.exit("Provide the work item ID.")
    m = re.match(r"(?:ADO-|AB#|#)?(\d+)$", str(raw).strip(), re.I)
    if not m:
        sys.exit(f"Invalid ID: '{raw}'. Use 'ADO-42' or '42'.")
    return int(m.group(1))


def wi_set_fields(pat, org, proj, wi_id_num, fields):
    ops = [{"op": "add", "path": f"/fields/{k}", "value": v} for k, v in fields.items()]
    return patch(pat, org, proj, f"wit/workitems/{wi_id_num}", ops)


def wi_set_state(pat, org, proj, wi_id_num, state=None, wi=None):
    """Moves the item to a final state. Different processes use different names, so the item's
    own type is asked which of its states is in the `Completed` category (this project's Bug
    calls it `Completed`, Agile's calls it `Closed`) and only then does it fall back to
    `DONE_STATE_CANDIDATES`. Returns the applied state or None."""
    candidates = [state] if state else []
    env_state = os.environ.get("DONE_STATE")
    if env_state and env_state not in candidates:
        candidates.append(env_state)
    candidates += [n for n in _states_in_category(pat, org, proj, "Completed",
                                                  wi_id_num=wi_id_num, wi=wi)
                   if n not in candidates]
    candidates += [s for s in DONE_STATE_CANDIDATES if s not in candidates]
    last = None
    for st in candidates:
        try:
            wi_set_fields(pat, org, proj, wi_id_num, {"System.State": st})
            return st
        except RuntimeError as e:
            last = e
    print(f"Warning: no final state accepted ({last})", file=sys.stderr)
    return None


_TYPE_STATES = {}


def wi_type_states(pat, org, proj, wi_type):
    """The states declared for a work item type, in the process's own order.

    Cached per project AND type — a poll claiming ten items must not ask ten times, but two
    projects can run different processes, where the same type name has different states
    ('Doing' in one, 'Active' in the other). Keying on the type alone would carry the first
    project's answer into the second and move its items to a state that does not exist
    there. Returns [] when the read fails, which only costs `wi_start_state` its fallback
    list."""
    if not wi_type:
        return []
    key = ((proj or "").lower(), wi_type)
    if key not in _TYPE_STATES:
        try:
            states = get(pat, org, proj,
                         f"wit/workitemtypes/{urllib.parse.quote(wi_type)}/states"
                         ).get("value") or []
        except RuntimeError as e:
            print(f"Warning: could not read the states of '{wi_type}': {e}", file=sys.stderr)
            states = []
        _TYPE_STATES[key] = states
    return _TYPE_STATES[key]


def _states_in_category(pat, org, proj, category, wi_id_num=None, wi=None, wi_type=None):
    """The item type's states that belong to `category`, in the process's own order.

    Empty when the type or the states can't be read — every caller keeps a hardcoded fallback
    list for that case, so this never raises."""
    try:
        if not wi_type:
            if wi is None and wi_id_num is not None:
                wi = wi_get(pat, org, proj, wi_id_num)
            wi_type = wi_f(wi or {}).get("System.WorkItemType") or ""
        return [s.get("name") for s in wi_type_states(pat, org, proj, wi_type)
                if (s.get("category") or "") == category and s.get("name")]
    except RuntimeError as e:
        print(f"Warning: could not read the '{category}' states: {e}", file=sys.stderr)
        return []


def wi_start_state(pat, org, proj, wi_id_num, wi=None):
    """Moves a just-claimed item to its in-progress state, so the board column follows the
    `ai-working` tag instead of leaving everything parked in New.

    The state name is not guessable — it depends on the process *and* on the work item type
    — so the type is asked for its own states and the one whose **category** is `InProgress`
    wins; `WORKING_STATE_CANDIDATES` is only the fallback if that read fails. `WORKING_STATE`
    forces a name, like `DONE_STATE` does for the final one.

    Never fatal, and never raises: the tag is what governs the queue, so an item that is
    genuinely being worked must not be handed back just because its column refused to move.
    Returns the state applied, or None if nothing changed."""
    try:
        if wi is None:
            wi = wi_get(pat, org, proj, wi_id_num)
        f = wi_f(wi)
        current = f.get("System.State") or ""
        states = wi_type_states(pat, org, proj, f.get("System.WorkItemType") or "")
        category = {s.get("name"): (s.get("category") or "") for s in states}

        # Claiming must never reopen a finished item. `Cancelled` is caught here by its
        # category — it is not in CLOSED_STATES, which only the fallback path can consult.
        if category.get(current) in ("Completed", "Removed") or (
                not category and current in CLOSED_STATES):
            return None
        if category.get(current) == "InProgress":
            return None                     # already there (a re-claim, a retried run)

        candidates = []
        forced = os.environ.get("WORKING_STATE")
        if forced:
            candidates.append(forced)
        candidates += [s.get("name") for s in states
                       if (s.get("category") or "") == "InProgress"
                       and s.get("name") not in candidates]
        candidates += [s for s in WORKING_STATE_CANDIDATES if s not in candidates]

        last = None
        for st in candidates:
            try:
                wi_set_fields(pat, org, proj, wi_id_num, {"System.State": st})
                return st
            except RuntimeError as e:
                last = e
        print(f"Warning: no in-progress state accepted for {wi_id_num} ({last})",
              file=sys.stderr)
    except RuntimeError as e:
        print(f"Warning: could not move {wi_id_num} to in progress: {e}", file=sys.stderr)
    return None


def wi_restore_state(pat, org, proj, wi_id_num, state):
    """Undoes `wi_start_state` when the claim is rolled back. Best effort: the tag going
    back to the queue is what matters, the column is cosmetic."""
    if not state:
        return
    try:
        wi_set_fields(pat, org, proj, wi_id_num, {"System.State": state})
    except RuntimeError as e:
        print(f"Warning: could not put {wi_id_num} back to '{state}', it is still "
              f"showing as in progress: {e}", file=sys.stderr)


def wi_reopen_state(pat, org, proj, wi_id_num, wi=None):
    """Takes an item out of a done state, so the queue can see it again.

    `finish` closes the item as soon as the PR is open, so an item coming back for a second
    attempt (a rejected PR) is sitting in `Completed` — and `ready_items` filters those out
    (`CLOSED_STATES`), which would leave it carrying `ai-ready` forever without ever being
    picked up. The type's own `Proposed` state wins; `READY_STATE` forces a name.

    Returns the state applied, or None if the item was already open. **Raises** when no state
    was accepted — unlike `wi_start_state`, this one is not cosmetic: an item stuck in a done
    state is out of the queue for good, so the caller has to report it."""
    if wi is None:
        wi = wi_get(pat, org, proj, wi_id_num)
    f = wi_f(wi)
    current = f.get("System.State") or ""
    wi_type = f.get("System.WorkItemType") or ""
    states = wi_type_states(pat, org, proj, wi_type)
    category = {s.get("name"): (s.get("category") or "") for s in states}

    if category:
        if category.get(current) not in ("Completed", "Removed"):
            return None
    elif current not in CLOSED_STATES:
        return None

    candidates = []
    forced = os.environ.get("READY_STATE")
    if forced:
        candidates.append(forced)
    candidates += [n for n in _states_in_category(pat, org, proj, "Proposed",
                                                  wi_type=wi_type) if n not in candidates]
    candidates += [s for s in REOPEN_STATE_CANDIDATES if s not in candidates]

    last = None
    for st in candidates:
        try:
            wi_set_fields(pat, org, proj, wi_id_num, {"System.State": st})
            return st
        except RuntimeError as e:
            last = e
    raise RuntimeError(f"{wi_id_num} is in '{current}' and no open state was accepted, so the "
                       f"queue cannot see it again: {last}")


# ─── Tags ────────────────────────────────────────────────────────────────────

def tags_get(wi):
    raw = wi_f(wi).get("System.Tags") or ""
    return {t.strip() for t in raw.split(";") if t.strip()}


def tags_write(pat, org, proj, wi_id_num, tag_set):
    """Overwrites System.Tags with exactly `tag_set`.

    Must be `replace`: on System.Tags Azure DevOps treats `add` as a *merge* — it unions
    the value with the existing tags and answers 200 without bumping `rev`, so no tag is
    ever removed (ai-working would stick forever). `replace` needs the field to already
    exist, hence the fallback for items that have never been tagged.

    Both the fallback and a partly-applied `replace` can leave the item with tags we meant
    to drop while still answering 200, so the response is checked against what was asked
    for. A claim that quietly failed is worse than a loud one: the item stays in the queue
    and gets worked twice."""
    value = "; ".join(sorted(tag_set))
    ops = [{"op": "replace", "path": "/fields/System.Tags", "value": value}]
    try:
        res = patch(pat, org, proj, f"wit/workitems/{wi_id_num}", ops)
    except RuntimeError:
        res = wi_set_fields(pat, org, proj, wi_id_num, {"System.Tags": value})

    written = tags_get(res)
    if written and {t.lower() for t in written} != {t.lower() for t in tag_set}:
        leftover = sorted(t for t in written
                          if t.lower() not in {x.lower() for x in tag_set})
        raise RuntimeError(
            f"tags of {wi_id_num} were not written as asked: wanted "
            f"[{'; '.join(sorted(tag_set))}], got [{'; '.join(sorted(written))}]"
            + (f" — these should have been removed: {', '.join(leftover)}" if leftover
               else ""))
    return res


def tags_update(pat, org, proj, wi_id_num, remove=(), add=()):
    """Removes and adds tags while preserving the rest (case-insensitive comparison)."""
    wi = wi_get(pat, org, proj, wi_id_num)
    current = tags_get(wi)
    drop = {t.lower() for t in remove if t}
    kept = {t for t in current if t.lower() not in drop}
    kept |= {t for t in add if t}
    if kept != current:
        tags_write(pat, org, proj, wi_id_num, kept)
    return kept


# ─── Comments ───────────────────────────────────────────────────────────────

def comment(pat, org, proj, wi_id_num, text):
    return post(pat, org, proj, f"wit/workitems/{wi_id_num}/comments",
                {"text": text}, ver=API_PREVIEW_COMMENTS)


def wi_comments(pat, org, proj, wi_id_num, top=20):
    """Oldest-first comments on the item. Never raises: a broken read must not stop a fetch."""
    try:
        data = get(pat, org, proj,
                   f"wit/workitems/{wi_id_num}/comments?$top={top}&order=desc",
                   ver=API_PREVIEW_COMMENTS)
    except RuntimeError as e:
        print(f"Warning: could not read the comments of {wi_id_num}: {e}", file=sys.stderr)
        return []
    items = data.get("comments") or []
    items.sort(key=lambda c: c.get("createdDate") or "")
    return items


def comment_once(pat, org, proj, wi_id_num, marker, body):
    """Comments only if no earlier comment carries the same marker."""
    try:
        existing = get(pat, org, proj, f"wit/workitems/{wi_id_num}/comments",
                       ver=API_PREVIEW_COMMENTS)
        if any(marker in (c.get("text") or "")
               for c in (existing.get("comments") or [])):
            return False
    except RuntimeError:
        pass
    try:
        comment(pat, org, proj, wi_id_num, f"{marker}<br/>{body}")
        return True
    except RuntimeError as e:
        print(f"Warning: could not comment on {wi_id_num}: {e}", file=sys.stderr)
        return False


# ─── HTML ────────────────────────────────────────────────────────────────────

_TAG_RE = re.compile(r"<[^>]+>")


def strip_html(text):
    """ADO descriptions are HTML; returns readable text."""
    if not text:
        return ""
    t = re.sub(r"(?i)<br\s*/?>", "\n", text)
    t = re.sub(r"(?i)</(p|div|li|tr|h[1-6])>", "\n", t)
    t = re.sub(r"(?i)<li[^>]*>", "- ", t)
    t = _TAG_RE.sub("", t)
    t = html.unescape(t)
    return re.sub(r"\n{3,}", "\n\n", t).strip()


def to_html(text):
    """Text/markdown -> simple HTML accepted by ADO's long-text fields."""
    return html.escape(text or "").replace("\n", "<br/>\n")


# ─── Repository resolution ──────────────────────────────────────────────────

# `Target-Repo:` declares one repo; `Target-Repos:` declares an integration item — several
# repos, in dependency order, the first one being the provider. Both are read the same way,
# so repeating the singular line works as a synonym for the plural list.
_TARGET_LINE_RE = re.compile(r"Target-Repos?:\s*(.+)", re.I)
# A comma or semicolon separates the URLs on a plural line, so neither can be part of one.
# A backtick can't either: it closes the inline-code span around a quoted example, and
# swallowing it yields a repo name the shape check below would still accept — a URL nobody
# can clone. Excluding it here also keeps such a token from reaching `resolve_repos`'
# refusal check, where a quoted example would block the item instead of being ignored.
_TARGET_URL_RE = re.compile(r"https?://[^\s\"'<>)\],;`]+")
# The same token with the backtick allowed back in, used only to quote a refused URL whole
# in the error: a filer told their URL is `.../admin`` cannot see what is wrong with it,
# whereas `.../admin`id`` — what they actually typed — explains itself.
_POISONED_URL_RE = re.compile(r"https?://[^\s\"'<>)\],;]+")
# Allowlist, not a blocklist: a work item's description reaches this value, and it is later
# spliced into pipeline/shell commands (clone, ado.py calls), so anything not on the list —
# backtick, $, {, }, &, |, (, ), etc. — is rejected rather than merely "not specifically
# blocked". Legit org/project/repo segments are letters, digits, '-', '_', '.', '~', and
# percent-encoding (repo names with spaces, e.g. "AI Agents Documentation", show up
# percent-encoded and must keep working). The charset alone is not the whole story, though:
# percent-encoding can smuggle a metacharacter *through* it (e.g. "repo%60id%60" decodes to
# "repo`id`") — `_norm_repo` below also checks the decoded form.
_ADO_SEGMENT = r"(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+"
# The visualstudio.com subdomain segment excludes a literal dot (as the original blocklist
# did) so it cannot be widened into an extra, attacker-chosen DNS label.
_ADO_VSTS_HOST_SEGMENT = r"(?:[A-Za-z0-9_~-]|%[0-9A-Fa-f]{2})+"
_ADO_REPO_RE = re.compile(
    rf"^https://(?:dev\.azure\.com/{_ADO_SEGMENT}/{_ADO_SEGMENT}"
    rf"|{_ADO_VSTS_HOST_SEGMENT}\.visualstudio\.com/{_ADO_SEGMENT})"
    rf"/_git/{_ADO_SEGMENT}$"
)
# Checked against the PERCENT-DECODED url, after the charset allowlist above already passed
# it: a repo name legitimately contains a space (percent-encoded, e.g. "AI Agents
# Documentation" -> "AI%20Agents%20Documentation"), so a decoded space is allowed here on
# purpose. Anything a shell (or the vso logging command syntax) would act on is not: quotes,
# backtick, $, &, |, ;, <, >, (, ), {, }, backslash, and control characters (CR/LF/TAB/NUL).
_DECODED_UNSAFE_RE = re.compile(r"[`$&|;<>(){}\\'\"\r\n\t\x00]")


def _norm_repo(url):
    """Normalizes an Azure Repo URL, or None if it isn't one."""
    if not url:
        return None
    url = url.strip().rstrip("/")
    if "\n" in url or "\r" in url:
        return None            # a command separator (shell or vso logging), never legitimate
    if url.lower().endswith(".git"):
        url = url[:-4]                     # NEVER rstrip('.git'): it would eat the repo name
    url = url.split("?")[0].split("#")[0]
    if not _ADO_REPO_RE.fullmatch(url):
        return None
    if _DECODED_UNSAFE_RE.search(urllib.parse.unquote(url)):
        return None
    return url


def repo_name(url):
    """Repository name from the URL (or the string itself, if it already is the name)."""
    m = re.search(r"/_git/([^/?&#]+)", url or "")
    return urllib.parse.unquote(m.group(1)) if m else url


def repo_map():
    path = os.path.join(root_dir(), "ado-repo-map.json")
    if not os.path.exists(path):
        return {}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        print(f"Warning: invalid ado-repo-map.json ({e})", file=sys.stderr)
        return {}
    return {k: v for k, v in data.items() if not k.startswith("_")}


def _norm_area(area):
    return (area or "").replace("/", "\\").strip("\\")


def _repo_from_area(area, org, proj):
    area = _norm_area(area)
    rmap = {_norm_area(k): v for k, v in repo_map().items()}
    if area in rmap:
        return rmap[area], f"ado-repo-map.json ('{area}')"
    best_k, best_v = "", None
    for k, v in rmap.items():
        # Prefix keys match whole area segments only: `employees` covers
        # `employees\Backend`, never the sibling area `employeesBonus`.
        if k and area.startswith(k + "\\") and len(k) > len(best_k):
            best_k, best_v = k, v
    if best_v:
        return best_v, f"ado-repo-map.json prefix '{best_k}'"
    parts = [p for p in area.split("\\") if p]
    if len(parts) >= 2:
        name = parts[1]
        return (f"https://dev.azure.com/{org}/{urllib.parse.quote(proj)}"
                f"/_git/{urllib.parse.quote(name)}",
                f"area path convention ('{name}')")
    return None, None


def scoped_repos(explicit=None):
    """The repo scope of this session: `--repo` flags, else `LOOP_REPOS`, else no limit.

    Returns a set of normalized lowercase URLs, or None for "every repo".

    `LOOP_REPOS` (semicolon/comma/space separated) is how `cycle.ps1` pins a whole session
    to the repos picked in its menu. It is read here, at the bottom, so a command that
    forgets to pass `--repo` still cannot reach outside the selection — including the
    `ado.py` calls the subagents make on their own."""
    raw = [r for r in (explicit or []) if r]
    if not raw:
        raw = [p for p in re.split(r"[;,\s]+", os.environ.get("LOOP_REPOS") or "") if p]
    scope = set()
    for r in raw:
        norm = _norm_repo(r)
        if not norm:
            sys.exit(f"Repo scope: '{r}' is not an Azure Repo URL "
                     f"(https://dev.azure.com/<org>/<project>/_git/<repo>).")
        scope.add(norm.lower())
    return scope or None


def in_scope(url, scope):
    if not scope:
        return True
    return (_norm_repo(url) or (url or "")).lower() in scope


def in_scope_all(urls, scope):
    """(every_repo_in_scope, the ones that are not) — the rule for an integration item.

    All or nothing on purpose: a session that selected only one side of an integration must
    not start it. Landing half of a coordinated change is the one outcome worse than not
    picking the item up at all, so a missing repo takes the whole item out of scope."""
    missing = [u for u in (urls or []) if not in_scope(u, scope)]
    return (not missing), missing


def area_for_repo(url):
    """Area path configured for a repo (reverse lookup in the map), or None."""
    target = _norm_repo(url) or (url or "").rstrip("/")
    for area, repo in repo_map().items():
        if (_norm_repo(repo) or repo.rstrip("/")) == target:
            return _norm_area(area)
    return None


# Fence delimiter (``` or ~~~, 3+, optional info string) and Markdown's indented-code-block
# rule (4+ spaces or a tab) — both mark a line as quoted syntax rather than a declaration.
_FENCE_RE = re.compile(r"^(`{3,}|~{3,})")
_INDENT_RE = re.compile(r"^(?: {4,}|\t)")


def _inline_code_spans(line):
    """The `` `backtick-delimited` `` spans of `line`, computed once — `_first_declaration`
    asks about several positions on the same line, and re-scanning per position is
    quadratic."""
    return [m.span() for m in re.finditer(r"`[^`]*`", line)]


def _inside_inline_code(spans, pos):
    """True if `pos` falls inside one of `spans`."""
    return any(start <= pos < end for start, end in spans)


def _fenced_lines(lines):
    """Indexes of lines that fall inside a *closed* fence.

    An unterminated fence (an odd delimiter left dangling by a filer who forgot to close
    it) must not suppress the rest of the text: that silently drops a real declaration,
    which then resolves to the area path or to nothing — worse than the bug this guards
    against, so an unclosed fence degrades to prose instead of swallowing everything after
    it. A ``` block is also not closed by a ~~~ line, so the opening delimiter's character
    is remembered and matched on close."""
    suppressed = set()
    open_at = None  # (line index, delimiter char)
    for i, line in enumerate(lines):
        m = _FENCE_RE.match(line.strip())
        if not m:
            continue
        delim = m.group(1)[0]
        if open_at is None:
            open_at = (i, delim)
        elif open_at[1] == delim:
            suppressed.update(range(open_at[0], i + 1))
            open_at = None
    return suppressed


def _first_declaration(line):
    """The line's first `Target-Repo(s):` match that is not sitting inside inline code, or
    None.

    `_TARGET_LINE_RE`'s capture is greedy to end of line, so a first match starting inside
    a `` `backtick span` `` swallows the rest of the line — including a second, real
    declaration later on the same line — before that match is even rejected. Re-searching
    from just past the rejected match's start (not its end, which is already end of line)
    finds that later declaration instead."""
    spans = _inline_code_spans(line)
    pos = 0
    while True:
        m = _TARGET_LINE_RE.search(line, pos)
        if not m:
            return None
        if not _inside_inline_code(spans, m.start()):
            return m
        pos = m.start() + 1


def _declaration_captures(text):
    """The capture of every line that really declares a target, in order.

    A line only counts when it is real prose: an occurrence inside a fenced or indented code
    block, or inside inline backticks, is a repro snippet quoting the syntax (the example in
    a hunter finding's body), not a target, and must not be parsed as one — that turned
    single-repo bug reports into accidental integration items (ADO-32).

    Both readers below go through here, so `resolve_repos`' "was any token refused?" check
    and the list it guards can never disagree about which lines were declarations: a quoted
    example that one of them ignored and the other did not would block a perfectly valid
    item."""
    lines = (text or "").split("\n")
    fenced = _fenced_lines(lines)
    for i, line in enumerate(lines):
        if i in fenced or _FENCE_RE.match(line.strip()) or _INDENT_RE.match(line):
            continue
        m = _first_declaration(line)
        if m:
            yield m.group(1)


def _target_line_raw_urls(text):
    """Every URL-shaped token on a Target-Repo(s) line, in order — valid or not.

    `resolve_repos` filters this itself (rather than calling `_norm_repo` here) so it can
    tell "some tokens are refused" from "none survived", instead of just the latter: an
    integration item's second repo being malformed must block the whole item, not silently
    shrink it to the first one that happened to be valid.

    `_TARGET_URL_RE` stops at a backtick, which is right when that backtick closes the
    inline-code span the URL was quoted inside: the span is the filer's punctuation and was
    never part of the URL. When the URL did NOT start inside a span, the backtick is a
    character the filer put in the URL itself — it is put back on the token so `_norm_repo`
    refuses it and the item is blocked, rather than the URL silently resolving to the
    truncated repo name in front of it (ADO-31 poisons exactly this way)."""
    out = []
    for capture in _declaration_captures(text):
        spans = _inline_code_spans(capture)
        for m in _TARGET_URL_RE.finditer(capture):
            token = m.group()
            if (capture[m.end():m.end() + 1] == "`"
                    and not _inside_inline_code(spans, m.start())):
                whole = _POISONED_URL_RE.match(capture, m.start())
                token = whole.group() if whole else token + "`"
            out.append(token)
    return out


def _target_urls(text):
    """Every repo URL declared by a Target-Repo/Target-Repos line, in order, deduped.

    A line only counts as a declaration when it is real prose: an occurrence inside a fenced
    or indented code block, or inside inline backticks, is a repro snippet quoting the syntax
    (the example in a hunter finding's body), not a target, and must not be parsed as one —
    that turned single-repo bug reports into accidental integration items (ADO-32).

    Deduping is not cosmetic: an HTML description often carries the same URL twice (the
    anchor's text and its href), and a repo listed twice would be cloned and PR'd twice.
    Assumes the caller (`resolve_repos`) has already checked that no token on the line was
    refused by `_norm_repo` — this function alone cannot tell "nothing was declared" apart
    from "everything declared was rejected"."""
    out, seen = [], set()
    for raw in _target_line_raw_urls(text):
        url = _norm_repo(raw)
        if url and url.lower() not in seen:
            seen.add(url.lower())
            out.append(url)
    return out


def resolve_repos(pat, org, proj, wi):
    """(repos, source) or ([], error message).

    `repos[0]` is the primary — the repo every single-repo path works in. More than one
    means an integration item: the list keeps the order it was declared in, which is the
    dependency order the multi-repo loop implements them in (provider first)."""
    desc = strip_html(wi_f(wi).get("System.Description") or "")
    repro = strip_html(wi_f(wi).get("Microsoft.VSTS.TCM.ReproSteps") or "")
    for text in (desc, repro):
        # Checked BEFORE the success return below: a Target-Repos line with one good URL
        # and one bad one must block the item, not quietly work the good one alone — half
        # of an integration landing is worse than not starting it (see CLAUDE.md). Filtering
        # by "which tokens are refused" (not by comparing counts) also means a URL that is
        # legitimately declared twice — e.g. an HTML anchor's text and its href — is never
        # mistaken for a refusal once `_target_urls` dedupes it.
        refused = [r for r in _target_line_raw_urls(text) if not _norm_repo(r)]
        if refused:
            bad = ", ".join(repr(r) for r in refused)
            return [], (
                f"{wi_id(wi)}'s Target-Repo(s) line names {bad}, which is not an Azure Repo "
                f"URL (wrong host or shape, or it contains characters that are not valid in "
                f"one: https://dev.azure.com/<org>/<project>/_git/<repo>). Fix the URL in "
                f"the work item description; the area path is not used as a fallback here."
            )
        urls = _target_urls(text)
        if urls:
            return urls, ("work item description (Target-Repo)" if len(urls) == 1 else
                          f"work item description (Target-Repos, {len(urls)} repos)")
    area = wi_f(wi).get("System.AreaPath") or ""
    url, src = _repo_from_area(area, org, proj)
    if url and src.startswith("ado-repo-map.json"):
        return [url], src                     # explicit mapping: always wins
    default = _default_target(pat, org, proj, wi, url)
    if default:
        return [default], "local clone (DEFAULT_TARGET_REPO)"
    if url:
        return [url], src
    return [], (
        f"{wi_id(wi)} has no repository configured (area path '{area}').\n"
        f"Options:\n"
        f"  A) Work item description: Target-Repo: "
        f"https://dev.azure.com/{org}/{proj}/_git/<repo>\n"
        f"     (an integration item lists several: Target-Repos: <url-a>, <url-b>)\n"
        f"  B) ado-repo-map.json: {{ \"{area}\": "
        f"\"https://dev.azure.com/{org}/{proj}/_git/<repo>\" }}\n"
        f"  C) Rename the area path's second segment to the repo name."
    )


_REPO_NAMES_CACHE = {}


def _project_repo_names(pat, org, project):
    """Lower-cased repo names of a project (cached per process), or None on failure."""
    key = (org, project.lower())
    if key not in _REPO_NAMES_CACHE:
        try:
            _REPO_NAMES_CACHE[key] = {
                (r.get("name") or "").lower()
                for r in get(pat, org, project, "git/repositories").get("value") or []}
        except RuntimeError:
            _REPO_NAMES_CACHE[key] = None
    return _REPO_NAMES_CACHE[key]


def _default_target(pat, org, proj, wi, convention_url):
    """DEFAULT_TARGET_REPO for an item that names no repo, or None.

    Set by `local-env` when Claude runs inside a local clone: that clone is the target of
    every item of its project that does not say otherwise. What still says otherwise, in
    order: a Target-Repo(s) line and ado-repo-map.json (handled by the caller), and an area
    path whose second segment is the name of ANOTHER repo that really exists in the project
    (the convention). An area segment that is not a repo name (a team, a feature area) no
    longer blocks the item: it lands in the local clone. Items of other projects are never
    redirected."""
    default = _norm_repo(os.environ.get("DEFAULT_TARGET_REPO") or "")
    if not default:
        return None
    item_proj = (wi_f(wi).get("System.TeamProject") or proj or "").lower()
    if item_proj and item_proj != project_of(default).lower():
        return None
    if convention_url and repo_name(convention_url).lower() != repo_name(default).lower():
        names = _project_repo_names(pat, org, project_of(default))
        if names and repo_name(convention_url).lower() in names:
            return None                       # the area path names another real repo
    return default


def resolve_repo(pat, org, proj, wi):
    """(repo_url, source) or (None, error message) — the primary repo only.

    Every single-repo path goes through here and is unaffected by an item declaring more
    than one repo. A caller that must honour the whole list calls `resolve_repos`."""
    repos, src = resolve_repos(pat, org, proj, wi)
    return (repos[0] if repos else None), src


# ─── Queue queries ──────────────────────────────────────────────────────────

def _states_clause():
    return ",".join(f"'{s}'" for s in CLOSED_STATES)


def _wiql_lit(value):
    """Body of a WIQL string literal: a single quote is escaped by doubling it.

    Only needed where the value comes from the command line (`list --tag/--type`); the
    queue queries interpolate names this file owns."""
    return str(value).replace("'", "''")


def ready_items(pat, org, proj, ready, working, order_by_priority=True):
    order = ("[Microsoft.VSTS.Common.Priority] ASC, [System.CreatedDate] ASC"
             if order_by_priority else "[System.CreatedDate] ASC")
    return wi_query(pat, org, proj, f"""
        SELECT [System.Id] FROM WorkItems
        WHERE [System.TeamProject] = @project
          AND [System.Tags] CONTAINS '{ready}'
          AND [System.Tags] NOT CONTAINS '{working}'
          AND [System.State] NOT IN ({_states_clause()})
        ORDER BY {order}
    """)


def tag_names():
    return (os.environ.get("READY_TAG", "ai-ready"),
            os.environ.get("WORKING_TAG", "ai-working"),
            os.environ.get("FAILED_TAG", "ai-failed"))


def review_tag():
    """Tag left on an item whose PR is waiting for the human vote."""
    return os.environ.get("REVIEW_TAG", "ai-in-review")


def env_flag(name, default=False):
    v = os.environ.get(name)
    if v is None or v.strip() == "":
        return default
    return v.strip().lower() in ("1", "true", "yes", "on")


# ─── Git (Repos e PRs) ───────────────────────────────────────────────────────

def repo_info(pat, org, proj, repo):
    name = repo_name(repo)
    return get(pat, org, proj, f"git/repositories/{urllib.parse.quote(name)}")


def pr_web_url(org, proj, repo, pr_id):
    return (f"https://dev.azure.com/{org}/{urllib.parse.quote(proj)}"
            f"/_git/{urllib.parse.quote(repo_name(repo))}/pullrequest/{pr_id}")


def authed_clone_url(pat, url):
    """Clone URL with the PAT embedded. Contains a secret: never echo it in a public log."""
    p = urllib.parse.urlsplit(url)
    return urllib.parse.urlunsplit(
        (p.scheme, f"ai-loop:{urllib.parse.quote(pat, safe='')}@{p.netloc}",
         p.path, "", ""))


def repo_default_branch(info):
    return re.sub(r"^refs/heads/", "", info.get("defaultBranch") or "refs/heads/main")


def branch_exists(pat, org, proj, repo_id, branch):
    ref = f"refs/heads/{branch}"
    try:
        refs = get(pat, org, proj,
                   f"git/repositories/{repo_id}/refs?filter=heads/"
                   f"{urllib.parse.quote(branch)}").get("value") or []
    except RuntimeError:
        return False
    return any(r.get("name") == ref for r in refs)


ZERO_SHA = "0" * 40

# The branches the gate model is built on. `main` is the trunk, the others are the gates.
GATE_DEFAULT = "main"
GATE_BRANCHES = ("dev", "integrations")

# Seeded into an empty repo. `text=auto eol=lf` normalizes line endings at the source, so a
# Windows clone doesn't turn the first diff into a CRLF storm that buries the real change.
BOOTSTRAP_FILES = {".gitattributes": "* text=auto eol=lf\n"}


def repo_branches(pat, org, proj, repo_id):
    """{branch: tip sha} for every head. An empty dict means the repo has no commits."""
    try:
        refs = get(pat, org, proj,
                   f"git/repositories/{repo_id}/refs?filter=heads/").get("value") or []
    except RuntimeError:
        return {}
    return {r["name"][len("refs/heads/"):]: r.get("objectId") for r in refs
            if (r.get("name") or "").startswith("refs/heads/")}


def seed_commit(pat, org, proj, repo_id, branch, name):
    """Writes the very first commit server-side, giving an empty repo its first branch.

    The pushes API instead of a clone: no working copy to set up, and no PAT to leak into a
    temporary directory."""
    files = {**BOOTSTRAP_FILES, "README.md": f"# {name}\n"}
    body = {
        "refUpdates": [{"name": f"refs/heads/{branch}", "oldObjectId": ZERO_SHA}],
        "commits": [{
            "comment": "Initial commit (repo-init)",
            "changes": [{"changeType": "add", "item": {"path": f"/{p}"},
                         "newContent": {"content": c, "contentType": "rawtext"}}
                        for p, c in sorted(files.items())],
        }],
    }
    res = post(pat, org, proj, f"git/repositories/{repo_id}/pushes", body)
    return ((res.get("refUpdates") or [{}])[0]).get("newObjectId")


def create_branch(pat, org, proj, repo_id, branch, sha):
    """Points a new ref at an existing commit. Returns None on success, else why it failed.

    The refs API answers HTTP 200 even when it refused the update — the verdict lives in
    `updateStatus`, and a branch policy that blocks the creation shows up there. Trusting the
    HTTP status alone would report a branch that does not exist."""
    body = [{"name": f"refs/heads/{branch}", "oldObjectId": ZERO_SHA, "newObjectId": sha}]
    res = post(pat, org, proj, f"git/repositories/{repo_id}/refs", body)
    upd = (res.get("value") or [{}])[0]
    if upd.get("success"):
        return None
    return upd.get("updateStatus") or "unknown failure"


def default_base(pat, org, proj, info):
    """The branch the loop targets: `dev` when it exists, else the repo's default.

    Code and docs must agree here — the approval policy is scoped to a branch, so a PR
    aimed at a branch the policy doesn't cover would have no gate at all."""
    if branch_exists(pat, org, proj, info["id"], "dev"):
        return "dev"
    return repo_default_branch(info)


# ─── Branch policies (the human-approval gate) ───────────────────────────────

# Well-known policy type id, stable across organizations: "Minimum number of reviewers".
POLICY_MIN_APPROVERS = "fa4e907d-c16b-4a4c-9dfa-4906e5d171dd"


def _scope_covers(scope, repo_id, ref):
    """Does a policy scope entry apply to this repo + branch?"""
    for s in scope or []:
        rid = s.get("repositoryId")
        if rid and str(rid).lower() != str(repo_id).lower():
            continue
        name = s.get("refName")
        if not name:                      # whole repo / whole project
            return True
        kind = (s.get("matchKind") or "exact").lower()
        if kind == "exact" and name.rstrip("/") == ref:
            return True
        if kind != "exact" and ref.startswith(name):    # prefix, defaultBranch
            return True
    return False


def _is_gate(c):
    """Does this policy configuration actually hold a merge until someone approves?

    Advisory (non-blocking), disabled, or zero-approver policies show up in the same list
    and look like a gate from a distance. They are not one."""
    if ((c.get("type") or {}).get("id") or "").lower() != POLICY_MIN_APPROVERS:
        return False
    if not c.get("isEnabled") or not c.get("isBlocking"):
        return False
    return ((c.get("settings") or {}).get("minimumApproverCount") or 0) >= 1


def _is_project_wide(pol):
    """True when the policy is not pinned to a repository, so it covers them all.

    This is what makes the gate ambient — and what makes editing such a policy on behalf
    of one repo a project-wide act."""
    return any(not s.get("repositoryId")
               for s in ((pol.get("settings") or {}).get("scope") or []))


def _gate_policies(pat, org, proj):
    """(blocking min-approver policies, error). The error is not "no policy": see below."""
    try:
        cfgs = get(pat, org, proj,
                   f"policy/configurations?policyType={POLICY_MIN_APPROVERS}"
                   ).get("value") or []
    except RuntimeError as e:
        return [], str(e)
    return [c for c in cfgs if _is_gate(c)], None


def min_approver_policy(pat, org, proj, repo_id, branch):
    """The blocking min-approvers policy covering `branch`.

    Returns (policy_or_None, error_or_None). An error is NOT the same as "no policy":
    when we cannot tell, the caller must assume there is no gate and refuse to arm
    auto-complete — otherwise a PR would merge with nobody having looked at it."""
    ref = f"refs/heads/{branch}"
    cfgs, err = _gate_policies(pat, org, proj)
    if err:
        return None, err
    for c in cfgs:
        if _scope_covers((c.get("settings") or {}).get("scope"), repo_id, ref):
            return c, None
    return None, None


def project_gate_policy(pat, org, proj, branch):
    """The blocking min-approvers policy covering `branch` in EVERY repo of the project.

    A scope entry with no `repositoryId` is not tied to a repository: it applies to the ones
    that exist and to the ones created afterwards. Azure DevOps emits no "repository created"
    event, so a gate that had to be applied per repo would always have a window where a new
    repo is unguarded. A project-scoped policy has no such window — nothing runs at creation
    time because the policy already exists."""
    ref = f"refs/heads/{branch}"
    cfgs, err = _gate_policies(pat, org, proj)
    if err:
        return None, err
    for c in cfgs:
        shared = [s for s in (c.get("settings") or {}).get("scope") or []
                  if not s.get("repositoryId")]
        if shared and _scope_covers(shared, None, ref):
            return c, None
    return None, None


# ─── Subcommands ────────────────────────────────────────────────────────────

def cmd_poll(args):
    """Triggers the worker pipeline for each ai-ready work item.

    Reads the board of every project in scope; the pipeline it triggers is the one in the
    primary project (`ADO_PIPELINE_ID` is a single pipeline), and each run is told which
    project its item came from through the `project` template parameter."""
    pat, org, home_proj = creds()
    pipeline_id = os.environ.get("ADO_PIPELINE_ID")
    if not pipeline_id:
        sys.exit("Missing ADO_PIPELINE_ID (id of the orchestrator-work pipeline).")
    ready, working, _failed = tag_names()
    ref = os.environ.get("ADO_PIPELINE_REF", "main")
    projects = scoped_projects(getattr(args, "project", None), default=home_proj)

    items = [(p, wi) for p in projects
             for wi in ready_items(pat, org, p, ready, working, order_by_priority=False)]
    if not items:
        print("No ai-ready work item found.")
        return

    scope = scoped_repos(args.repo)
    dispatched = blocked = skipped = 0
    for proj, wi in items:
        ident, num = wi_id(wi), wi["id"]
        repo_urls, err = resolve_repos(pat, org, proj, wi)
        if not repo_urls:
            blocked += 1
            print(f"- {ident}: {err}")
            comment_once(pat, org, proj, num, "<!-- ai-loop:no-repo -->", to_html(err))
            continue
        repo_url = repo_urls[0]
        ok, missing = in_scope_all(repo_urls, scope)
        if not ok:
            skipped += 1
            if len(repo_urls) > 1:
                print(f"- {ident}: integration item skipped, outside this session's scope: "
                      f"{', '.join(missing)}")
            continue

        # Claim BEFORE dispatching: if two polls run together, the second one no longer
        # sees the item. If the dispatch fails, the tag goes back.
        try:
            tags_update(pat, org, proj, num, remove=[ready], add=[working])
        except RuntimeError as e:
            print(f"- {ident}: could not claim ({e})", file=sys.stderr)
            continue
        was_state = wi_f(wi).get("System.State") or ""
        started = wi_start_state(pat, org, proj, num, wi)

        shown = repo_url if len(repo_urls) == 1 else " + ".join(repo_urls)
        print(f"- {ident} ({proj}) -> {shown} : triggering pipeline")
        url = (f"https://dev.azure.com/{org}/{urllib.parse.quote(home_proj)}"
               f"/_apis/pipelines/{pipeline_id}/runs?api-version={API}")
        try:
            result = _req("POST", url, pat, body={
                "resources": {"repositories": {"self": {"refName": f"refs/heads/{ref}"}}},
                # One repo goes to the pipeline. On an integration item that is the primary;
                # the full list travels in the item's description, and `/work-issue` gives
                # `Target-Repos:` precedence over the repo it is handed. `project` is the
                # item's own — the run must read the board it came from, not the primary.
                "templateParameters": {"issue": ident, "repo_url": repo_url,
                                       "project": proj},
            })
            print(f"  Run #{result.get('id')} created (state: {result.get('state')})")
            dispatched += 1
        except RuntimeError as e:
            print(f"  ! failed to trigger: {e}", file=sys.stderr)
            try:                                   # give the item back to the queue
                tags_update(pat, org, proj, num, remove=[working], add=[ready])
            except RuntimeError:
                print(f"  ! and the {working} tag got stuck on {ident}", file=sys.stderr)
            if started:                            # …and back to the column it came from
                wi_restore_state(pat, org, proj, num, was_state)

    print(f"\nDone. Dispatched: {dispatched} | Blocked: {blocked}"
          + (f" | Outside the repo scope: {skipped}" if scope else ""))


def cmd_next(args):
    """Next ready work item (claims it, unless --peek). JSON or NONE.

    Honours the session's repo scope (`--repo`, else `LOOP_REPOS`): an item whose target
    repo was not selected is left alone — untouched and still `ai-ready` — so a session
    limited to two repos cannot start work in the other eight. An integration item
    (`Target-Repos:`) needs **every** one of its repos in the scope, not just the first.

    Honours the project scope the same way (`--project`, else `LOOP_PROJECTS`, else every
    configured project): the queues are read in the order the projects are listed, so the
    first project in scope is served before the second one is even asked."""
    pat, org, proj = creds()
    ready, working, _failed = tag_names()
    scope = scoped_repos(args.repo)
    projects = scoped_projects(getattr(args, "project", None), default=proj)

    blocked, out_of_scope = [], []
    for proj in projects:
        for wi in ready_items(pat, org, proj, ready, working):
            ident, num = wi_id(wi), wi["id"]
            repo_urls, err = resolve_repos(pat, org, proj, wi)
            if not repo_urls:
                blocked.append({"identifier": ident, "project": proj, "reason": err})
                comment_once(pat, org, proj, num, "<!-- ai-loop:no-repo -->", to_html(err))
                continue
            repo_url = repo_urls[0]
            ok, missing = in_scope_all(repo_urls, scope)
            if not ok:
                # An integration item is all or nothing: naming what is missing is the only
                # way the caller can tell "not my repo" from "half of it is not in this
                # session".
                out_of_scope.append({"identifier": ident, "project": proj,
                                     "repo_url": repo_url,
                                     "repo_urls": repo_urls, "missing": missing})
                continue
            started = None
            if not args.peek:
                try:
                    tags_update(pat, org, proj, num, remove=[ready], add=[working])
                except RuntimeError as e:
                    # Never hand out an item we failed to claim: it is still `ai-ready`, so
                    # the next poll/run would pick it up and work it a second time.
                    blocked.append({"identifier": ident, "project": proj,
                                    "reason": f"could not claim: {e}"})
                    print(f"Warning: did not claim {ident}, skipping it: {e}",
                          file=sys.stderr)
                    continue
                started = wi_start_state(pat, org, proj, num, wi)
            print(json.dumps({
                "identifier": ident,
                "id": num,
                "state": started or (wi_f(wi).get("System.State") or ""),
                "repo_url": repo_url,
                # The full list, so a caller can tell an integration item apart without
                # parsing the description again. One repo -> a single-element list.
                "repo_urls": repo_urls,
                "multi_repo": len(repo_urls) > 1,
                "repo_source": err,          # on success, err carries the source
                "project": proj,
                "title": wi_f(wi).get("System.Title") or "",
                "type": wi_f(wi).get("System.WorkItemType") or "",
                "url": wi_url(num, org, proj),
                "blocked": blocked,
                "out_of_scope": out_of_scope,
            }, ensure_ascii=False))
            return

    print("NONE")
    if blocked or out_of_scope:
        print(json.dumps({"blocked": blocked, "out_of_scope": out_of_scope},
                         ensure_ascii=False), file=sys.stderr)


def cmd_list(args):
    """Lists work items as JSON, with the repo each one resolves to.

    Every other queue command here answers "what should the loop work next"; this one
    answers "what is on the board", because it is what backs `cycle.ps1`'s pick-an-issue
    menu. So, unlike `next`, it deliberately shows items that are NOT `ai-ready` (with
    their tags and state) and items whose repository does not resolve — a picker has to be
    able to display those and refuse them, not silently drop them and leave you wondering
    where the item went.

    Strictly read-only: nothing is claimed, no tag moves and no comment is posted, so
    opening the menu costs an item nothing even if you then pick a different one.

    Honours the session's repo scope like every other subcommand (`--repo`, else
    `LOOP_REPOS`). Under a scope, an item whose repo does not resolve is dropped too: we
    cannot show it as belonging to the selection.

    With several projects in scope the boards are read one after another and returned as a
    single list, each entry naming its own `project` — that is the one list the picker
    shows. `--top` then caps each project separately: a shared cap would let a busy board
    push a quiet one's items off the page, and the menu would simply never offer them."""
    pat, org, proj = creds()
    ready, working, _failed = tag_names()
    review = review_tag()
    scope = scoped_repos(args.repo)
    projects = scoped_projects(getattr(args, "project", None), default=proj)

    where = ["[System.TeamProject] = @project"]
    if not args.all:
        where.append(f"[System.State] NOT IN ({_states_clause()})")
    for tag in args.tag:
        where.append(f"[System.Tags] CONTAINS '{_wiql_lit(tag)}'")
    if args.type:
        where.append(f"[System.WorkItemType] = '{_wiql_lit(args.type)}'")

    entries, out_of_scope = [], 0
    for proj in projects:
        items = wi_query(pat, org, proj, f"""
            SELECT [System.Id] FROM WorkItems
            WHERE {' AND '.join(where)}
            ORDER BY [Microsoft.VSTS.Common.Priority] ASC, [System.CreatedDate] ASC
        """, top=args.top)

        for wi in items:
            num = wi["id"]
            f = wi_f(wi)
            tags = sorted(tags_get(wi))
            low = {t.lower() for t in tags}
            repo_urls, src = resolve_repos(pat, org, proj, wi)
            repo_url = repo_urls[0] if repo_urls else None
            if scope and not (repo_urls and in_scope_all(repo_urls, scope)[0]):
                out_of_scope += 1
                continue
            entries.append({
                "identifier": wi_id(wi),
                "id": num,
                "project": proj,
                "title": f.get("System.Title") or "",
                "type": f.get("System.WorkItemType") or "",
                "state": f.get("System.State") or "",
                "area_path": f.get("System.AreaPath") or "",
                "tags": tags,
                "ready": ready.lower() in low,
                "working": working.lower() in low,
                "in_review": review.lower() in low,
                "repo_url": repo_url,
                "repo_urls": repo_urls,
                "repo_name": repo_name(repo_url) if repo_url else None,
                "repo_names": [repo_name(u) for u in repo_urls],
                "multi_repo": len(repo_urls) > 1,
                "repo_source": src if repo_url else None,
                # The reason the item cannot be worked, or None. `resolve_repo` puts its
                # how-to-fix text in `src` when it fails, which is exactly what a picker
                # should show next to a greyed-out row.
                "blocked": None if repo_url else src,
                "url": wi_url(num, org, proj),
            })

    if args.count:
        print(len(entries))
        return
    print(json.dumps(entries, indent=2, ensure_ascii=False))
    if out_of_scope:
        print(f"{out_of_scope} item(s) outside the repo scope were not listed.",
              file=sys.stderr)


def cmd_claim(args):
    """Claims an item explicitly: ai-ready -> ai-working.

    `next` and `poll` claim as part of choosing an item. This is for the paths that skip
    them — `/work-issue <id>` run by hand, or a manual run of the work pipeline. Without it
    the item keeps `ai-ready` while it is being worked, so the next poll picks it up and
    works it a second time."""
    pat, org, proj = creds()
    num = parse_id(args.id)
    ready, working, _failed = tag_names()
    proj, wi = wi_locate(pat, org, num, proj,
                         scoped_projects(getattr(args, "project", None), default=proj))
    before = tags_get(wi)
    low = {t.lower() for t in before}

    if working.lower() in low and ready.lower() not in low:
        # Not a claim, but still worth moving the column: an item already carrying the tag
        # and left in New is exactly the drift this is meant to fix. No-op if it is there.
        started = wi_start_state(pat, org, proj, num, wi)
        print(json.dumps({"identifier": f"ADO-{num}", "claimed": False,
                          "reason": f"already {working}", "tags": sorted(before),
                          "state": started or (wi_f(wi).get("System.State") or "")},
                         ensure_ascii=False))
        return
    kept = tags_update(pat, org, proj, num, remove=[ready], add=[working])
    started = wi_start_state(pat, org, proj, num, wi)
    print(json.dumps({"identifier": f"ADO-{num}", "claimed": True,
                      "was_ready": ready.lower() in low, "tags": sorted(kept),
                      "state": started or (wi_f(wi).get("System.State") or "")},
                     ensure_ascii=False))


def cmd_fetch(args):
    """Writes ISSUE.md from a work item."""
    pat, org, proj = creds()
    num = parse_id(args.id or os.environ.get("ISSUE"))
    proj, wi = wi_locate(pat, org, num, proj,
                         scoped_projects(getattr(args, "project", None), default=proj))
    f = wi_f(wi)
    ident = wi_id(wi)
    out = args.out or os.environ.get("OUT", "ISSUE.md")
    repo_urls, src = resolve_repos(pat, org, proj, wi)
    repo_url = repo_urls[0] if repo_urls else None

    desc = strip_html(f.get("System.Description") or "")
    repro = strip_html(f.get("Microsoft.VSTS.TCM.ReproSteps") or "")

    with open(out, "w", encoding="utf-8") as fh:
        fh.write(f"# {ident}: {f.get('System.Title', '(no title)')}\n\n")
        fh.write(f"ADO: {wi_url(num, org, proj)}\n")
        # Which board this came from: with several projects configured, the loop's later
        # `finish`/`comment` calls have to be aimed at this one, not at the primary.
        fh.write(f"Project: {proj}\n")
        fh.write(f"Type: {f.get('System.WorkItemType', 'Work Item')}\n")
        fh.write(f"State: {f.get('System.State', '')}\n")
        fh.write(f"Area: {f.get('System.AreaPath', '')}\n")
        fh.write(f"Tags: {f.get('System.Tags', '')}\n")
        if repo_url:
            fh.write(f"Target-Repo: {repo_url}   <!-- source: {src} -->\n")
            # The loop reads this header, not the description: without the plural line here
            # an integration item would look single-repo and land only half the change.
            if len(repo_urls) > 1:
                fh.write(f"Target-Repos: {', '.join(repo_urls)}"
                         f"   <!-- integration item: worked in this order -->\n")
        else:
            fh.write(f"Target-Repo: NOT RESOLVED — {src}\n")
        fh.write("\n## Description\n\n")
        fh.write((desc or "_(no description)_") + "\n")
        if repro:
            fh.write("\n## Repro steps\n\n" + repro + "\n")
        # The discussion is where a rejected attempt left its reason: an item that comes
        # back to the queue only carries that context through here.
        if args.comments > 0:
            notes = wi_comments(pat, org, proj, num, top=args.comments)
            if notes:
                fh.write("\n## Discussion (most recent last)\n\n")
                for c in notes:
                    who = ((c.get("createdBy") or {}).get("displayName") or "?")
                    when = (c.get("createdDate") or "")[:10]
                    text = strip_html(c.get("text") or "").replace("\n", "\n  ")
                    fh.write(f"- **{who}** ({when}): {text}\n")

    print(f"Wrote {out} for {ident}: {f.get('System.Title', '')}")
    if not repo_url:
        sys.exit(src)


def cmd_resolve(args):
    pat, org, proj = creds()
    num = parse_id(args.id)
    proj, wi = wi_locate(pat, org, num, proj,
                         scoped_projects(getattr(args, "project", None), default=proj))
    repo_urls, src = resolve_repos(pat, org, proj, wi)
    if not repo_urls:
        sys.exit(src)
    repo_url = repo_urls[0]
    if args.all:
        # One per line, in dependency order: `--url-only` stays the primary alone, so the
        # callers that read a single URL from it keep working.
        for u in repo_urls:
            print(u)
    elif args.url_only:
        print(repo_url)
    else:
        print(json.dumps({"identifier": wi_id(wi), "project": proj,
                          "repo_url": repo_url,
                          "repo_urls": repo_urls,
                          "multi_repo": len(repo_urls) > 1,
                          "source": src}, ensure_ascii=False))


def cmd_projects(args):
    """The projects the loop may act in — the list `setup.ps1` writes and the session menu
    reads.

    Default: the configured ones (`ADO_PROJECTS`, else `ADO_PROJECT`), each with how many
    repos and how many ai-ready items it holds, so the menu can show where the work is.
    `--all` asks the organization instead, which is what setup offers you to choose from:
    it lists every project the PAT can see, marking the ones already configured. That form
    needs no project of its own — being asked for one before choosing it is the chicken and
    egg this command exists to break."""
    if args.all:
        pat, org = creds_org()
        proj = (os.environ.get("ADO_PROJECT") or "").strip()
    else:
        pat, org, proj = creds()
    configured = configured_projects(proj)
    scope = scoped_projects(getattr(args, "project", None), default=proj)

    if args.all:
        try:
            found = _req("GET", _org_url(org, "projects?$top=500&stateFilter=wellFormed"),
                         pat).get("value") or []
        except RuntimeError as e:
            sys.exit(f"Could not list the projects of organization '{org}': {e}\n"
                     f"The PAT needs Project and Team (Read).")
        names = _dedupe_projects([p.get("name") for p in found if p.get("name")])
        # Alphabetical, not the API's order: this is a menu, and a configured project that
        # no longer exists in the organization still has to show up as missing.
        names = sorted(names, key=str.lower)
        gone = [c for c in configured if c.lower() not in {n.lower() for n in names}]
        names += gone
    else:
        names = configured
        gone = []

    entries = []
    for name in names:
        row = {"name": name,
               "configured": any(c.lower() == name.lower() for c in configured),
               "in_scope": project_in_scope(name, scope),
               "primary": name.lower() == (proj or "").lower(),
               "exists": name not in gone}
        if args.with_queue and row["exists"]:
            try:
                repos = [r for r in (get(pat, org, name, "git/repositories").get("value")
                                     or []) if not r.get("isDisabled")]
                row["repos"] = len(repos)
            except RuntimeError as e:
                # A project the PAT can see but not read the repos of is still worth
                # listing: the menu greys the counts out instead of dropping the row.
                row["repos"] = None
                row["error"] = str(e)
            ready, working, _failed = tag_names()
            try:
                row["ai_ready"] = len(ready_items(pat, org, name, ready, working))
            except RuntimeError as e:
                row["ai_ready"] = None
                row.setdefault("error", str(e))
        entries.append(row)

    if args.names_only:
        for e in entries:
            print(e["name"])
        return
    print(json.dumps(entries, indent=2, ensure_ascii=False))


def cmd_repos(args):
    """Repos watched by the hunter: those in ado-repo-map.json; with --all, all of the
    projects' in scope.

    Every entry names its own `project`, and the repos of all the projects in scope come
    back in one list: the session's repo menu is a menu of the whole loop's reach, not of
    one project's."""
    pat, org, proj = creds()
    projects = scoped_projects(getattr(args, "project", None), default=proj)
    entries = []
    if not args.all:
        seen = set()
        for area, url in repo_map().items():
            norm = _norm_repo(url) or url
            if norm in seen:
                continue
            # The map is one file for the whole loop, so it can name repos in projects this
            # session did not select: they are not part of its reach and are left out here.
            mapped = project_of(norm)
            if mapped and not project_in_scope(mapped, projects):
                continue
            seen.add(norm)
            entries.append({"name": repo_name(norm), "repo_url": norm,
                            "project": mapped or proj,
                            "area_path": _norm_area(area)})
    if not entries:
        for p in projects:
            for r in get(pat, org, p, "git/repositories").get("value") or []:
                if r.get("isDisabled"):
                    continue
                url = (f"https://dev.azure.com/{org}/{urllib.parse.quote(p)}"
                       f"/_git/{urllib.parse.quote(r['name'])}")
                entries.append({"name": r["name"], "repo_url": url, "project": p,
                                "area_path": area_for_repo(url)})
    # Sorted by project first: two projects can hold a repo of the same name, and the menu
    # has to show them as the two different repositories they are.
    entries.sort(key=lambda e: ((e.get("project") or "").lower(), e["name"].lower()))

    if args.with_queue:
        # How many ai-ready items resolve to each repo, so a picker can show where the work
        # actually is instead of making you guess from the names.
        ready, working, _failed = tag_names()
        counts = {}
        for p in projects:
            for wi in ready_items(pat, org, p, ready, working):
                urls, _src = resolve_repos(pat, org, p, wi)
                # An integration item is queued work in every repo it targets, so it counts
                # once for each — otherwise the picker shows an empty queue on the consumer
                # side.
                for url in urls:
                    key = (_norm_repo(url) or url).lower()
                    counts[key] = counts.get(key, 0) + 1
        for e in entries:
            e["ai_ready"] = counts.get(e["repo_url"].lower(), 0)

    if args.url_only:
        for e in entries:
            print(e["repo_url"])
        return
    print(json.dumps(entries, indent=2, ensure_ascii=False))


def cmd_git_setup(args):
    """Configures git to authenticate to dev.azure.com with the PAT (without exposing a URL)."""
    pat, org, _proj = creds()
    source = os.environ.get("ADO_AUTH_SOURCE", "")
    if not args.unset and source.startswith("git credential helper"):
        # The access came from git itself: git already authenticates to this org, and
        # copying the helper's secret into the global config would only duplicate it.
        print(f"git already has access to {org} ({source}); nothing to configure.")
        return
    header = f"AUTHORIZATION: {_auth(pat)}"
    scope = "https://dev.azure.com/"
    cfg = ["--global"] if not args.local else []

    def git(*a):
        # --global is a `git config` flag, not a `git` flag: it goes AFTER the subcommand.
        r = subprocess.run(["git", a[0], *cfg, *a[1:]], capture_output=True, text=True)
        if r.returncode != 0 and "--unset" not in a:
            # Never echo the args: one of them is the Authorization header (the PAT).
            shown = " ".join(x if header not in x else "<redacted>" for x in a)
            sys.exit(f"git {shown} failed: {(r.stderr or r.stdout).strip()}")
        return r

    if args.unset:
        git("config", "--unset-all", f"http.{scope}.extraheader")
        print("Azure DevOps git credential removed.")
        return

    git("config", f"http.{scope}.extraheader", header)
    git("config", f"http.https://{org}.visualstudio.com/.extraheader", header)
    if args.identity:
        git("config", "user.name", os.environ.get("GIT_USER_NAME", "ai-loop"))
        git("config", "user.email",
            os.environ.get("GIT_USER_EMAIL", "ai-loop@noreply.azure.com"))
    if pat.startswith("Bearer "):
        print(f"git configured for {scope} (Bearer header from {source}). It is a "
              f"short-lived token: run `git-setup --unset` when done.")
    else:
        print(f"git configured for {scope} (Basic header with the PAT).")


def cmd_clone_url(args):
    pat, _org, _proj = creds()
    if pat.startswith(("Basic ", "Bearer ")):
        sys.exit("clone-url needs a PAT: the access in use comes from an existing credential "
                 f"({os.environ.get('ADO_AUTH_SOURCE', 'unknown')}). Clone with the plain URL "
                 "instead; git already authenticates (or run git-setup).")
    url = _norm_repo(args.repo)
    if not url:
        sys.exit(f"Invalid Azure Repo URL: {args.repo}")
    print(authed_clone_url(pat, url))


def create_repo_api(pat, org, proj, name):
    """Creates the repository and returns the API's own object (id, name, webUrl, …)."""
    name = (name or "").strip()
    if not name:
        sys.exit("create-repo: --name is required and cannot be empty.")

    # Resolve the project id — required by the repo creation body
    proj_data = _req("GET", _org_url(org, f"projects/{urllib.parse.quote(proj)}"), pat)
    project_id = proj_data.get("id")
    if not project_id:
        sys.exit(f"create-repo: could not resolve project id for '{proj}'.")

    body = {"name": name, "project": {"id": project_id}}
    try:
        result = post(pat, org, proj, "git/repositories", body)
    except RuntimeError as e:
        msg = str(e)
        if "TF400948" in msg or "already exists" in msg.lower():
            sys.exit(
                f"create-repo: repository '{name}' already exists in project '{proj}'.\n"
                f"Use 'scripts/ado repos --all' to list existing repos."
            )
        if "HTTP 401" in msg or "HTTP 403" in msg:
            # Creating a repo needs more than the Code (Read & write) the rest of the loop
            # uses — without naming the scope this reads like a bad PAT, which it is not.
            sys.exit(f"create-repo: not authorized to create a repository in '{proj}'.\n"
                     f"{msg}\nThe PAT needs Code (Read, write & manage); the loop's other "
                     f"commands only need Read & write.")
        raise

    # `webUrl` is the clean .../_git/<name> form. `remoteUrl` carries a `<org>@` userinfo
    # part, which `_norm_repo` rejects — so it would be useless to every other subcommand.
    repo_url = _norm_repo(result.get("webUrl")) or _norm_repo(result.get("remoteUrl"))
    if not repo_url:
        repo_url = (f"https://dev.azure.com/{org}/{urllib.parse.quote(proj)}"
                    f"/_git/{urllib.parse.quote(result.get('name') or name)}")
    result["webUrl"] = repo_url
    return result


def cmd_create_repo(args):
    """Creates a new Git repository in the ADO project and prints its clone URL.

    It is born into the gate model, not bare: `repo-init` runs right after, so the branches
    the project-wide policies name exist from the start. `--bare` opts out.

    The session scope (LOOP_REPOS) is checked *before* the repository is created — creating
    one is itself a write outside the boundary, so `--bare` does not exempt it — and again on
    the URL Azure DevOps actually gives back, as a safety net.

    `--project` says which project it is born in; without it, the session's own."""
    pat, org, proj = creds()
    scope = scoped_repos()
    proj = project_for_arg(args.name, proj, getattr(args, "project", None), "create-repo")

    # Same URL construction as create_repo_api's fallback, and the same `.strip()` it applies
    # to the name — otherwise `--name ' api '` would be refused for a repo that is in scope.
    # Refusing here means nothing is created at all. An empty name is create_repo_api's own
    # error to report, so it is left to fall through rather than read as a scope refusal.
    name = (args.name or "").strip()
    planned = (f"https://dev.azure.com/{org}/{urllib.parse.quote(proj)}"
               f"/_git/{urllib.parse.quote(name)}")
    if name and not in_scope(planned, scope):
        sys.exit(f"create-repo: '{name}' is outside this session's repo scope "
                 f"(LOOP_REPOS). Nothing was touched.")

    result = create_repo_api(pat, org, proj, args.name)
    repo_url = result["webUrl"]

    # Canonical-URL net: ADO's own webUrl can differ from the prediction (project name
    # escaping, casing). The repo exists by now, so say so — but still nothing is pushed.
    if not in_scope(repo_url, scope):
        sys.exit(f"create-repo: '{result.get('name') or args.name}' resolved to {repo_url}, "
                 f"outside this session's repo scope (LOOP_REPOS). The repository was "
                 f"created; nothing was pushed to it.")

    out = {
        "name": result.get("name"),
        "repo_url": repo_url,
        "default_branch": result.get("defaultBranch", "refs/heads/main"),
        "is_empty": result.get("size", 0) == 0,
    }
    if not getattr(args, "bare", False):
        branches, default = _gate_model(args)
        have, done, rejected = repo_init_apply(pat, org, proj, result, branches, default)
        out.update({"branches": sorted(have), "init_actions": done,
                    "init_rejected": rejected})
        if rejected:
            out["hint"] = REJECTED_HINT

    if args.url_only:
        print(repo_url)
    else:
        print(json.dumps(out, indent=2, ensure_ascii=False))
    if out.get("init_rejected"):
        sys.exit(1)


def repo_shape(pat, org, proj, info, branches, default):
    """(branches present, what the gate model is still missing) for one repository."""
    have = repo_branches(pat, org, proj, info["id"])
    missing = []
    if not have:
        missing.append("(empty repository)")
    elif default not in have:
        missing.append(default)
    missing += [b for b in branches if b not in have]
    current = repo_default_branch(info)
    if have and current != default:
        missing.append(f"default branch is {current}")
    return have, missing


def repo_init_apply(pat, org, proj, info, branches, default):
    """Creates what the gate model needs, leaves the rest alone. Safe to run again.

    Idempotence is the whole point: this is meant to run on every repo, on every sweep, and
    do nothing at all when the shape is already right."""
    repo_id = info["id"]
    have = repo_branches(pat, org, proj, repo_id)
    done, rejected = [], {}

    if not have:
        sha = seed_commit(pat, org, proj, repo_id, default, info.get("name") or "repository")
        have[default] = sha
        done.append(f"seeded {default} with the initial commit")
    elif default not in have:
        # A repo with commits but no trunk: branch it off whatever it points at today rather
        # than inventing an orphan commit, so the history stays in one piece.
        src = repo_default_branch(info)
        src = src if src in have else sorted(have)[0]
        err = create_branch(pat, org, proj, repo_id, default, have[src])
        if err:
            rejected[default] = err
        else:
            have[default] = have[src]
            done.append(f"created {default} from {src}")

    base = have.get(default)
    for b in branches:
        if b in have or not base:
            continue
        err = create_branch(pat, org, proj, repo_id, b, base)
        if err:
            rejected[b] = err
        else:
            have[b] = base
            done.append(f"created {b} from {default}")

    if have.get(default) and repo_default_branch(info) != default:
        try:
            patch(pat, org, proj, f"git/repositories/{repo_id}",
                  {"defaultBranch": f"refs/heads/{default}"}, ct="application/json")
            done.append(f"default branch -> {default}")
        except RuntimeError as e:
            msg = str(e)
            if "HTTP 401" in msg or "HTTP 403" in msg:
                # Same scope wall as create-repo: changing a repository's properties is a
                # manage operation, not a write one. Naming it stops this reading as a bad
                # PAT — the branches above were created with the very same token.
                msg = (f"not authorized to change the default branch of {info.get('name')}. "
                       f"The PAT needs Code (Read, write & manage); the branches were "
                       f"created fine with Read & write. ({msg.strip()})")
            rejected["default branch"] = msg

    return have, done, rejected


def _gate_model(args):
    branches = [b.strip() for b in (getattr(args, "branches", "") or "").split(",")
                if b.strip()] or list(GATE_BRANCHES)
    return branches, (getattr(args, "default", "") or GATE_DEFAULT).strip()


REJECTED_HINT = (
    "A rejected ref update is usually a branch policy: the project-wide gate covers the "
    "branch before any repo has it, and creating it counts as a push. Either grant the "
    "loop's identity 'Bypass policies when pushing' (Project Settings -> Repositories -> "
    "Security), or create the branch from a PR.")


def cmd_repo_init(args):
    """Brings one repository to the branch shape the gates are written against.

    The project-wide policies (`policy-ensure --project-wide`) already cover every repo from
    the instant it is created — but a policy on `refs/heads/dev` guards nothing until some
    repo actually has a `dev`. This is that other half."""
    pat, org, proj = creds()
    branches, default = _gate_model(args)
    scope = scoped_repos()
    proj = project_for_arg(args.repo, proj, getattr(args, "project", None), "repo-init")

    try:
        info = repo_info(pat, org, proj, args.repo)
    except RuntimeError as e:
        if not (getattr(args, "create", False)
                and ("TF401019" in str(e) or "HTTP 404" in str(e))):
            raise
        info = create_repo_api(pat, org, proj, repo_name(args.repo))

    url = _norm_repo(info.get("webUrl")) or args.repo
    if not in_scope(url, scope):
        sys.exit(f"repo-init: '{info['name']}' is outside this session's repo scope "
                 f"(LOOP_REPOS). Nothing was touched.")

    if args.check:
        have, missing = repo_shape(pat, org, proj, info, branches, default)
        print(json.dumps({"ok": not missing, "repository": info["name"], "repo_url": url,
                          "branches": sorted(have), "missing": missing},
                         ensure_ascii=False))
        if missing:
            sys.exit(1)
        return

    have, done, rejected = repo_init_apply(pat, org, proj, info, branches, default)
    out = {"ok": not rejected, "repository": info["name"], "repo_url": url,
           "branches": sorted(have), "actions": done, "rejected": rejected}
    if rejected:
        out["hint"] = REJECTED_HINT
    print(json.dumps(out, indent=2, ensure_ascii=False))
    if rejected:
        sys.exit(1)


def cmd_repo_audit(args):
    """Sweeps every repo in scope for gate-model drift, and optionally repairs it.

    Azure DevOps emits no event when a repository is created, so a repo made in the portal is
    only ever noticed by a sweep like this one. The sweep is the reason nothing has to be
    remembered at creation time."""
    pat, org, proj = creds()
    branches, default = _gate_model(args)
    scope = scoped_repos(args.repo)
    projects = scoped_projects(getattr(args, "project", None), default=proj)

    rows, drifted = [], 0
    for proj in projects:
        for r in get(pat, org, proj, "git/repositories").get("value") or []:
            url = _norm_repo(r.get("webUrl")) or ""
            if not in_scope(url, scope):
                continue
            have, missing = repo_shape(pat, org, proj, r, branches, default)
            row = {"repository": r.get("name"), "project": proj, "repo_url": url,
                   "branches": sorted(have), "missing": missing}
            if missing and args.fix:
                have, done, rejected = repo_init_apply(pat, org, proj, r, branches, default)
                row.update({"branches": sorted(have), "actions": done,
                            "rejected": rejected})
                _have, row["missing"] = repo_shape(pat, org, proj, r, branches, default)
            if row["missing"]:
                drifted += 1
            rows.append(row)

    out = {"ok": drifted == 0, "projects": projects, "repositories": len(rows),
           "drifted": drifted, "fixed": bool(args.fix), "rows": rows}
    if any(r.get("rejected") for r in rows):
        out["hint"] = REJECTED_HINT
    print(json.dumps(out, indent=2, ensure_ascii=False))
    if drifted:
        sys.exit(1)


def cmd_policy_ensure(args):
    """Ensures the human-approval gate on the branch the loop targets.

    The loop opens PRs with auto-complete: Azure DevOps merges as soon as the branch
    policies are satisfied. If no "minimum number of reviewers" policy covers the target
    branch, "satisfied" means *immediately* — the PR would merge with no review. This
    creates that policy (approver count >= 1, the PR's creator does not count, votes reset
    on a new push), which is what turns the human's approve/reject into the merge gate.

    `--autonomous` (or `AI_AUTONOMY=1`) instead makes the creator's own vote count, so the
    loop can approve and merge its own PR. That deliberately removes the human gate: the
    policy still exists, but nothing outside the loop has to vote for a merge to happen.

    `--project-wide` creates the gate once for the whole project instead of per repository —
    see `project_gate_policy` for why that is the only form that covers a repo from the
    instant it is created."""
    pat, org, proj = creds()
    autonomous = getattr(args, "autonomous", False) or os.environ.get("AI_AUTONOMY") == "1"
    if getattr(args, "project_wide", False):
        # One gate per project in scope: the whole point of the project-wide form is that
        # no repository can appear unguarded, and a second project would be exactly that
        # gap if the sweep stopped at the primary one.
        gated = [_policy_ensure_project(args, pat, org, p, autonomous)
                 for p in scoped_projects(getattr(args, "project", None), default=proj)]
        if not all(gated):
            sys.exit(1)                      # --check found a project with no gate
        return
    if not args.repo:
        sys.exit("policy-ensure: --repo is required (or use --project-wide --branch <name>).")

    proj = project_for_arg(args.repo, proj, getattr(args, "project", None), "policy-ensure")
    info = repo_info(pat, org, proj, args.repo)
    repo_id = info["id"]
    branch = args.branch or default_base(pat, org, proj, info)
    ref = f"refs/heads/{branch}"

    pol, err = min_approver_policy(pat, org, proj, repo_id, branch)
    if err:
        sys.exit(f"Could not read the policies of {info['name']}: {err}\n"
                 f"The PAT needs Code (Read) and Project/Policy (Read, Write).")
    if pol:
        settings = pol.get("settings") or {}
        updated = False
        # An existing gate was created for a human: its `creatorVoteCounts` is False, so in
        # autonomous mode the loop's own approve would satisfy nothing and the PR would sit
        # there forever. Flip it — otherwise `--autonomous` silently does nothing here.
        if autonomous and not settings.get("creatorVoteCounts") and _is_project_wide(pol):
            # The policy covering this repo is the project's, shared by every other one.
            # Flipping it here would drop the human gate across the whole project while this
            # command reported a single repository. A repo-scoped policy is not a way out
            # either: ADO requires ALL applicable policies to be satisfied, so the project
            # one would keep blocking.
            sys.exit(
                f"Refusing to switch policy {pol.get('id')} to autonomous mode: it is scoped "
                f"to the whole project, not to {info['name']}.\n"
                f"Flipping it would remove the human approval gate from EVERY repository in "
                f"'{proj}'. Adding a repo-scoped policy would not help — every applicable "
                f"policy must be satisfied, so this one would still block.\n"
                f"If that is really what you want, say it explicitly:\n"
                f"  scripts/ado policy-ensure --project-wide --branch {branch} "
                f"--autonomous")
        if autonomous and not settings.get("creatorVoteCounts"):
            body = {"isEnabled": True, "isBlocking": True,
                    "type": {"id": POLICY_MIN_APPROVERS},
                    "settings": {**settings, "creatorVoteCounts": True}}
            try:
                pol = _req("PUT",
                           _url(org, proj, f"policy/configurations/{pol.get('id')}"),
                           pat, body=body)
                updated = True
            except RuntimeError as e:
                sys.exit(f"Could not switch the policy of {info['name']} ({ref}) to "
                         f"autonomous mode: {e}")
        print(json.dumps({"ok": True, "created": False, "updated": updated,
                          "repository": info["name"],
                          # Which repos this gate really covers. Without it, a project-wide
                          # policy reads as if it belonged to this repository alone.
                          "scope": "project" if _is_project_wide(pol) else "repository",
                          "branch": branch, "policy_id": pol.get("id"),
                          "autonomous": bool((pol.get("settings") or {})
                                             .get("creatorVoteCounts")),
                          "min_approvers": (pol.get("settings") or {})
                          .get("minimumApproverCount")}, ensure_ascii=False))
        return
    if args.check:
        print(json.dumps({"ok": False, "created": False, "repository": info["name"],
                          "scope": "repository", "branch": branch,
                          "reason": f"no blocking min-approvers policy on {ref}"},
                         ensure_ascii=False))
        sys.exit(1)

    body = {
        "isEnabled": True,
        "isBlocking": True,
        "type": {"id": POLICY_MIN_APPROVERS},
        "settings": {
            "minimumApproverCount": max(1, args.min_approvers),
            # The loop's own identity creates the PR: by default its vote must never satisfy
            # the gate. In autonomous mode it must, or the loop cannot merge its own PR.
            "creatorVoteCounts": autonomous,
            # A reject blocks completion.
            "allowDownvotes": False,
            "resetOnSourcePush": True,
            "resetRejectionsOnSourcePush": True,
            "scope": [{"repositoryId": repo_id, "refName": ref, "matchKind": "exact"}],
        },
    }
    try:
        created = post(pat, org, proj, "policy/configurations", body)
    except RuntimeError as e:
        sys.exit(f"Could not create the policy on {info['name']} ({ref}): {e}\n"
                 f"The PAT needs Project and Team (Read, Write) / Policy (Read, Write).")
    print(json.dumps({"ok": True, "created": True, "repository": info["name"],
                      "scope": "repository",
                      "branch": branch, "policy_id": created.get("id"),
                      "autonomous": autonomous,
                      "min_approvers": max(1, args.min_approvers)}, ensure_ascii=False))


def _policy_ensure_project(args, pat, org, proj, autonomous):
    """Ensures the gate for the whole project — every repository, including future ones.

    There is no branch to look at here and no repo to infer one from, so `--branch` is
    required: guessing would arm the gate on a name nobody pushes to and leave the real
    branch open. The policy may name a branch that exists in no repository yet; that is the
    point, and it becomes effective the moment some repo creates it.

    Returns whether this project ended up gated (rather than exiting on `--check`): with
    several projects to cover, the caller has to hear about all of them before it fails —
    an ungated second project that was never even looked at is the gap this closes."""
    branch = (args.branch or "").strip()
    if not branch:
        sys.exit("policy-ensure --project-wide: --branch is required. There is no repository "
                 "to infer it from, and a wrong guess leaves the real branch unguarded.")
    ref = f"refs/heads/{branch}"

    pol, err = project_gate_policy(pat, org, proj, branch)
    if err:
        sys.exit(f"Could not read the policies of '{proj}': {err}\n"
                 f"The PAT needs Project and Team (Read, Write) / Policy (Read, Write).")
    if pol:
        settings = pol.get("settings") or {}
        updated = False
        # Same trap as the per-repo path: an existing gate was written with
        # `creatorVoteCounts: false`, so asking for autonomous mode and getting "ok" back
        # without a write would leave the PR waiting on a vote that can never count.
        if autonomous and not settings.get("creatorVoteCounts"):
            body = {"isEnabled": True, "isBlocking": True,
                    "type": {"id": POLICY_MIN_APPROVERS},
                    "settings": {**settings, "creatorVoteCounts": True}}
            try:
                pol = _req("PUT",
                           _url(org, proj, f"policy/configurations/{pol.get('id')}"),
                           pat, body=body)
                settings = pol.get("settings") or {}
                updated = True
            except RuntimeError as e:
                sys.exit(f"Could not switch the project-wide policy on {ref} to "
                         f"autonomous mode: {e}")
        print(json.dumps({"ok": True, "created": False, "updated": updated,
                          "scope": "project", "project": proj, "branch": branch,
                          "policy_id": pol.get("id"),
                          "autonomous": bool(settings.get("creatorVoteCounts")),
                          "min_approvers": settings.get("minimumApproverCount")},
                         ensure_ascii=False))
        return True
    if args.check:
        print(json.dumps({"ok": False, "created": False, "scope": "project",
                          "project": proj, "branch": branch,
                          "reason": f"no project-wide min-approvers policy on {ref}"},
                         ensure_ascii=False))
        return False

    body = {
        "isEnabled": True,
        "isBlocking": True,
        "type": {"id": POLICY_MIN_APPROVERS},
        "settings": {
            "minimumApproverCount": max(1, args.min_approvers),
            "creatorVoteCounts": autonomous,
            "allowDownvotes": False,
            "resetOnSourcePush": True,
            "resetRejectionsOnSourcePush": True,
            # No `repositoryId`: this is what unpins the policy from any single repo. The
            # match is exact on purpose — a prefix on `refs/heads/dev` would also swallow
            # `develop` and `dev-spike`, gating branches nobody meant to protect.
            "scope": [{"repositoryId": None, "refName": ref, "matchKind": "exact"}],
        },
    }
    try:
        created = post(pat, org, proj, "policy/configurations", body)
    except RuntimeError as e:
        sys.exit(f"Could not create the project-wide policy on {ref}: {e}\n"
                 f"The PAT needs Project and Team (Read, Write) / Policy (Read, Write).")
    print(json.dumps({"ok": True, "created": True, "scope": "project", "project": proj,
                      "branch": branch, "policy_id": created.get("id"),
                      "autonomous": autonomous,
                      "min_approvers": max(1, args.min_approvers)}, ensure_ascii=False))
    return True


# Azure DevOps rejects a PR description longer than ~4000 characters with an HTTP 400, and
# `pr` is the last step of the loop: that 400 strands an already-pushed branch with no PR, no
# work-item link and no auto-complete. Clamping below the cap (the rest leaves headroom for
# the marker) turns a lost run into a slightly shorter description.
PR_DESCRIPTION_MAX = 3900
PR_TRUNCATION_MARK = "\n\n[... description truncated to fit Azure DevOps' limit ...]"


def clamp_pr_description(body):
    """The description cut to PR_DESCRIPTION_MAX chars, marker included, or left untouched."""
    body = body or ""
    if len(body) <= PR_DESCRIPTION_MAX:
        return body
    return body[:PR_DESCRIPTION_MAX - len(PR_TRUNCATION_MARK)] + PR_TRUNCATION_MARK


def cmd_pr(args):
    """Creates the PR, links the work item and arms auto-complete behind the approval gate."""
    pat, org, proj = creds()
    scope = scoped_repos()
    proj = project_for_arg(args.repo, proj, getattr(args, "project", None), "pr")
    info = repo_info(pat, org, proj, args.repo)
    url = _norm_repo(info.get("webUrl")) or args.repo
    if not in_scope(url, scope):
        sys.exit(f"pr: '{info['name']}' is outside this session's repo scope "
                 f"(LOOP_REPOS). Nothing was opened.")
    repo_id = info["id"]
    base = args.base or default_base(pat, org, proj, info)

    body = args.body
    if args.body_file:
        with open(args.body_file, encoding="utf-8") as f:
            body = f.read()

    payload = {
        "title": args.title,
        "description": clamp_pr_description(body),
        "sourceRefName": f"refs/heads/{args.head}",
        "targetRefName": f"refs/heads/{base}",
    }
    if args.work_item:
        payload["workItemRefs"] = [{"id": str(parse_id(args.work_item))}]

    pr = post(pat, org, proj, f"git/repositories/{repo_id}/pullrequests", payload)
    pr_id = pr.get("pullRequestId")
    url = pr_web_url(org, proj, info["name"], pr_id)

    # Auto-complete is on by default: the loop never merges by hand, the human's approval
    # does. It is armed ONLY behind a min-approvers policy — see cmd_policy_ensure.
    want_auto = bool(args.auto_complete) or (
        env_flag("ADO_AUTO_COMPLETE", True) and not args.no_auto_complete)
    auto, note, gate = None, None, None
    if want_auto:
        auto, note, gate = arm_auto_complete(pat, org, proj, repo_id, pr_id, base,
                                             args.strategy, args.repo)
    if note:
        print(f"Warning: {note}", file=sys.stderr)

    print(json.dumps({
        "pull_request_id": pr_id, "url": url, "repository": info["name"],
        "source": args.head, "target": base,
        "work_item": parse_id(args.work_item) if args.work_item else None,
        "auto_complete": bool(auto),
        "approval_gate": gate,
        "auto_complete_note": note,
    }, ensure_ascii=False))


def cmd_promote(args):
    """Opens the PR that moves a release train one gate forward: dev -> integrations -> main.

    The code in `dev` was already reviewed on its way in; this PR is the separate human
    decision to let it move on. Three things make it different from a feature PR:

    * it links no work item — `finish` closed those when the original PR went up, and
      completing this one would try to transition them a second time;
    * it never deletes its source branch, because `dev` and `integrations` are permanent;
    * it merges with no-fast-forward, so the promoted commits keep their identity instead of
      being squashed into one opaque commit per promotion."""
    pat, org, proj = creds()
    scope = scoped_repos()
    proj = project_for_arg(args.repo, proj, getattr(args, "project", None), "promote")
    info = repo_info(pat, org, proj, args.repo)
    repo_id = info["id"]
    url = _norm_repo(info.get("webUrl")) or args.repo
    if not in_scope(url, scope):
        sys.exit(f"promote: '{info['name']}' is outside this session's repo scope "
                 f"(LOOP_REPOS). Nothing was opened.")

    head, base = args.head.strip(), args.base.strip()
    heads = repo_branches(pat, org, proj, repo_id)
    missing = [b for b in (head, base) if b not in heads]
    if missing:
        sys.exit(f"promote: {info['name']} has no branch {', '.join(missing)}. Run:\n"
                 f"  scripts/ado repo-init --repo \"{url}\"")

    ahead = commits_ahead(pat, org, proj, repo_id, base, head)
    existing = open_pr_between(pat, org, proj, repo_id, head, base)

    if not ahead and not existing:
        # Nothing to promote is the normal answer on a schedule, not an error.
        print(json.dumps({"ok": True, "promoted": False, "repository": info["name"],
                          "head": head, "base": base, "commits": 0,
                          "reason": f"{base} is already up to date with {head}"},
                         ensure_ascii=False))
        return

    if existing:
        pr_id = existing.get("pullRequestId")
        print(json.dumps({"ok": True, "promoted": False, "repository": info["name"],
                          "head": head, "base": base, "commits": ahead,
                          "pull_request_id": pr_id,
                          "url": pr_web_url(org, proj, info["name"], pr_id),
                          "reason": "a promotion PR is already open and waiting for a vote"},
                         ensure_ascii=False))
        return

    title = args.title or f"Promote {head} -> {base} ({ahead} commit{'s'[:ahead ^ 1]})"
    body = args.body or (
        f"Promotion of `{head}` into `{base}`.\n\n"
        f"{ahead} commit(s), each already reviewed on its way into `{head}`. "
        f"Approving this PR is the decision to move them one gate forward.")
    pr = post(pat, org, proj, f"git/repositories/{repo_id}/pullrequests",
              {"title": title, "description": body,
               "sourceRefName": f"refs/heads/{head}",
               "targetRefName": f"refs/heads/{base}"})
    pr_id = pr.get("pullRequestId")

    auto, note, gate = None, None, None
    if not args.no_auto_complete:
        auto, note, gate = arm_auto_complete(
            pat, org, proj, repo_id, pr_id, base, args.strategy, url,
            delete_source=False,     # dev and integrations must survive the merge
            transition=False)        # no work items are linked; nothing to transition
    if note:
        print(f"Warning: {note}", file=sys.stderr)

    print(json.dumps({"ok": True, "promoted": True, "repository": info["name"],
                      "head": head, "base": base, "commits": ahead,
                      "pull_request_id": pr_id,
                      "url": pr_web_url(org, proj, info["name"], pr_id),
                      "auto_complete": bool(auto), "approval_gate": gate,
                      "auto_complete_note": note}, ensure_ascii=False))


def _completion_options(strategy, delete_source=True, transition=True):
    return {
        # True for a feature branch, which is disposable. NEVER for a promotion: `dev` and
        # `integrations` are permanent, and deleting one on merge would take the whole gate
        # chain out with it.
        "deleteSourceBranch": delete_source,
        "mergeStrategy": strategy,
        # THIS is what closes the work item in ADO — there is no magic word like on GitHub.
        "transitionWorkItems": transition,
    }


def _set_auto_complete(pat, org, proj, repo_id, pr_id, strategy,
                       delete_source=True, transition=True):
    user_id = whoami(pat, org)
    return _req("PATCH", _url(org, proj, f"git/repositories/{repo_id}/pullrequests/{pr_id}"),
                pat, body={"autoCompleteSetBy": {"id": user_id},
                           "completionOptions": _completion_options(
                               strategy, delete_source, transition)})


def arm_auto_complete(pat, org, proj, repo_id, pr_id, base, strategy, repo_arg,
                      delete_source=True, transition=True):
    """Arms auto-complete, but only behind a real approval gate. Returns (armed, note, gate).

    Without a blocking min-approvers policy, "all policies satisfied" is true the instant the
    PR opens, so arming it would merge unreviewed code."""
    pol, err = min_approver_policy(pat, org, proj, repo_id, base)
    if err:
        return None, (f"auto-complete NOT armed: could not read the branch policies ({err}). "
                      f"The PR stays open for a human to complete."), None
    if not pol:
        return None, (f"auto-complete NOT armed: no blocking min-approvers policy on "
                      f"refs/heads/{base}, so it would merge with no review. Run: "
                      f"scripts/ado policy-ensure --repo \"{repo_arg}\" "
                      f"--branch {base}"), None
    gate = (pol.get("settings") or {}).get("minimumApproverCount")
    try:
        _set_auto_complete(pat, org, proj, repo_id, pr_id, strategy,
                           delete_source, transition)
    except RuntimeError as e:
        return None, f"auto-complete could not be enabled: {e}", gate
    return True, None, gate


def commits_ahead(pat, org, proj, repo_id, base, target):
    """How many commits `target` carries that `base` does not — the size of the promotion."""
    res = get(pat, org, proj,
              f"git/repositories/{repo_id}/diffs/commits"
              f"?baseVersion={urllib.parse.quote(base)}"
              f"&targetVersion={urllib.parse.quote(target)}")
    return res.get("aheadCount") or 0


def open_pr_between(pat, org, proj, repo_id, head, base, status="active"):
    """An already-open PR for exactly this head->base, or None.

    Promotion is meant to be run on a schedule and by hand, over and over. Without this it
    would pile up a duplicate PR per run, all merging the same commits."""
    q = (f"git/repositories/{repo_id}/pullrequests"
         f"?searchCriteria.sourceRefName=refs/heads/{urllib.parse.quote(head)}"
         f"&searchCriteria.targetRefName=refs/heads/{urllib.parse.quote(base)}"
         f"&searchCriteria.status={status}")
    return next(iter(get(pat, org, proj, q).get("value") or []), None)


def _pr_votes(pr, exclude_id=None):
    """Reviewer votes, ignoring groups and (optionally) the loop's own identity.

    ADO votes: 10 approved, 5 approved with suggestions, 0 no vote, -5 waiting for the
    author, -10 rejected."""
    out = []
    for r in pr.get("reviewers") or []:
        if r.get("isContainer"):
            continue
        rid = r.get("id") or (r.get("identity") or {}).get("id")
        if exclude_id and rid == exclude_id:
            continue
        out.append({"name": r.get("displayName"), "id": rid, "vote": r.get("vote") or 0})
    return out


def _pr_row(pr, org, proj, exclude_id=None):
    rname = (pr.get("repository") or {}).get("name") or ""
    votes = _pr_votes(pr, exclude_id)
    return {
        "pull_request_id": pr.get("pullRequestId"),
        "repository": rname,
        # The project this PR was read from: every follow-up call the triage makes (votes,
        # completion, the linked work items) has to be aimed at it and not at the primary.
        "project": proj,
        "repo_url": (f"https://dev.azure.com/{org}/{urllib.parse.quote(proj)}"
                     f"/_git/{urllib.parse.quote(rname)}"),
        "repository_id": (pr.get("repository") or {}).get("id"),
        "title": pr.get("title"),
        "source": re.sub(r"^refs/heads/", "", pr.get("sourceRefName") or ""),
        "target": re.sub(r"^refs/heads/", "", pr.get("targetRefName") or ""),
        "created_by": (pr.get("createdBy") or {}).get("displayName"),
        "creation_date": pr.get("creationDate"),
        "is_draft": pr.get("isDraft", False),
        "votes": votes,
        "approved_by": [v["name"] for v in votes if v["vote"] >= 5],
        "rejected_by": [v["name"] for v in votes if v["vote"] <= -10],
        "waiting_by": [v["name"] for v in votes if v["vote"] == -5],
        "url": pr_web_url(org, proj, rname, pr.get("pullRequestId")),
    }


def _find_prs(pat, org, proj, repo=None, status="active", mine=False,
              branch_prefix=None, top=50, projects=None):
    """(rows, my_identity, skipped_repos). Rows carry the human votes, the loop's excluded.

    `repo` is a list (repeatable `--repo`); with none given the session scope `LOOP_REPOS`
    applies, so a scoped session never merges or abandons a PR in a repo it didn't select.

    With a scope it asks one repo at a time, so `top` caps each repository *after* the
    scoping. The project-wide endpoint caps *before* it: a page filled by repos this
    session did not pick would hide the ones it did, and the triage would leave a rejected
    PR standing without a word. Unscoped there is nothing to hide behind, so each project
    in scope is asked with the same single request.

    Each repo is asked in *its own* project, read from its URL: a scope spanning two
    projects would otherwise send every lookup to the primary one and lose half the PRs
    (or, with same-named repos, triage the wrong one).

    `skipped_repos` are the scoped repos whose listing failed while others answered: their
    PRs are missing from `rows`, so the caller must report it and exit non-zero — a partial
    list that reads as the whole one is the same silence, one level up. When *every* repo
    fails (or the only one does, or the project-wide call does) there is nothing partial
    about it and this raises."""
    scope = scoped_repos(repo if isinstance(repo, (list, tuple)) else [repo] if repo else [])
    st = status or "active"
    # (project, repo url) pairs. Without a repo scope the whole of each project in scope is
    # read in one request, which is what `None` stands for here.
    targets = ([(project_of(u) or proj, u) for u in sorted(scope)] if scope else
               [(p, None) for p in (projects or [proj])])
    prs, seen, skipped = [], set(), []
    for owner, url in targets:
        try:
            path = (f"git/pullrequests?searchCriteria.status={st}" if url is None else
                    f"git/repositories/{repo_info(pat, org, owner, url)['id']}"
                    f"/pullrequests?searchCriteria.status={st}")
            page = get(pat, org, owner, f"{path}&$top={top}").get("value") or []
        except RuntimeError as e:
            # One repo out of several failing is partial: the rest is still worth
            # triaging. The only repo failing is total, and an empty list would read as
            # "nothing to do" — so that one keeps raising, as it always did.
            if not scope or len(scope) == 1:
                raise
            skipped.append({"repository": repo_name(url), "repo_url": url,
                            "project": owner, "error": str(e)})
            print(f"Warning: could not list the PRs of {url}: {e}", file=sys.stderr)
            continue
        for pr in page:
            # A scope can name the same repo twice (the dev.azure.com and the
            # <org>.visualstudio.com form normalize apart), and abandoning — or
            # requeueing — the same PR twice is worse than not seeing it.
            if pr.get("pullRequestId") not in seen:
                seen.add(pr.get("pullRequestId"))
                prs.append((owner, pr))
    if skipped and len(skipped) == len(scope):
        # Not partial, total: returning [] here would be the very silence this avoids.
        raise RuntimeError("could not list the PRs of any repo in this session's scope: "
                           + "; ".join(f"{s['repo_url']}: {s['error']}" for s in skipped))

    me = None
    try:
        me = whoami(pat, org)
    except RuntimeError as e:
        if mine:
            # Failing open here would hand somebody else's PR to the triage — it would
            # abandon a human's rejected PR and requeue a work item that isn't ours.
            raise RuntimeError(f"could not identify the PAT, so 'only my PRs' cannot be "
                               f"enforced: {e}")
        print(f"Warning: could not identify the PAT ({e})", file=sys.stderr)

    rows = []
    for owner, pr in prs:
        if mine and (pr.get("createdBy") or {}).get("id") != me:
            continue
        src = re.sub(r"^refs/heads/", "", pr.get("sourceRefName") or "")
        if branch_prefix and not src.startswith(branch_prefix):
            continue
        row = _pr_row(pr, org, owner, exclude_id=me)
        if not in_scope(row["repo_url"], scope):
            continue
        rows.append(row)
    return rows, me, skipped


def cmd_pr_list(args):
    """The active PRs of every project in scope (optionally from a single repo), with the
    human votes."""
    pat, org, proj = creds()
    rows, _me, skipped = _find_prs(pat, org, proj, repo=args.repo, status=args.status,
                                   mine=args.mine, branch_prefix=args.branch_prefix,
                                   top=args.top,
                                   projects=scoped_projects(
                                       getattr(args, "project", None), default=proj))
    print(json.dumps(rows, indent=2, ensure_ascii=False))
    if skipped:
        # The list is still valid JSON on stdout, but it is not the whole list: exit 1 so
        # nothing reads it as "these are all the PRs".
        sys.exit(f"Incomplete: {len(skipped)} repo(s) in scope could not be listed: "
                 f"{', '.join(s['repo_url'] for s in skipped)}")


def pr_work_items(pat, org, proj, repo_id, pr_id):
    """Work items linked to the PR (the link `pr --work-item` created)."""
    try:
        return [int(w["id"]) for w in (get(
            pat, org, proj,
            f"git/repositories/{repo_id}/pullrequests/{pr_id}/workitems"
        ).get("value") or []) if str(w.get("id", "")).isdigit()]
    except RuntimeError as e:
        print(f"Warning: could not read the work items of PR !{pr_id}: {e}",
              file=sys.stderr)
        return []


def _abandon_pr(pat, org, proj, repo_id, pr_id):
    return _req("PATCH", _url(org, proj,
                              f"git/repositories/{repo_id}/pullrequests/{pr_id}"),
                pat, body={"status": "abandoned"})


def _complete_pr(pat, org, proj, repo_id, pr_id, strategy):
    pr = get(pat, org, proj, f"git/repositories/{repo_id}/pullrequests/{pr_id}")
    last = pr.get("lastMergeSourceCommit")
    if not last:
        raise RuntimeError(f"PR {pr_id} has no lastMergeSourceCommit "
                           f"(still computing the merge?).")
    return _req("PATCH", _url(org, proj,
                              f"git/repositories/{repo_id}/pullrequests/{pr_id}"),
                pat, body={"status": "completed",
                           "lastMergeSourceCommit": {"commitId": last["commitId"]},
                           "completionOptions": _completion_options(strategy)})


def cmd_pr_triage(args):
    """Acts on the human votes — the only human step in the cycle.

    approved  -> completes the PR (with --complete-approved; auto-complete usually got
                 there first, this covers the repos with no policy armed)
    rejected  -> abandons the PR and gives the work item back to the queue (ai-ready), with
                 the rejection recorded as a comment so the next run reads it
    otherwise -> left alone, reported as pending"""
    pat, org, home_proj = creds()
    proj = home_proj
    ready, working, _failed = tag_names()
    in_review = review_tag()
    projects = scoped_projects(getattr(args, "project", None), default=home_proj)

    if args.any_author and not (args.branch_prefix or args.repo):
        sys.exit("--any-author needs --branch-prefix or --repo: with no filter this would "
                 "abandon PRs the loop never opened.")

    rows, _me, skipped = _find_prs(pat, org, home_proj, repo=args.repo, status="active",
                                   mine=not args.any_author,
                                   branch_prefix=args.branch_prefix, top=args.top,
                                   projects=projects)

    merged, requeued, pending, waiting, failed = [], [], [], [], []
    for row in rows:
        pr_id = row["pull_request_id"]
        repo_id = row["repository_id"]
        # The PR's own project, not the session's primary: with several projects in scope
        # every call below (comment, abandon, complete) has to go to the one it came from.
        proj = row.get("project") or home_proj
        tag = f"!{pr_id} ({row['repository']})"

        if row["rejected_by"]:
            who = ", ".join(row["rejected_by"])
            items = pr_work_items(pat, org, proj, repo_id, pr_id)
            if args.dry_run:
                requeued.append({**{k: row[k] for k in ("pull_request_id", "repository",
                                                        "url", "source")},
                                 "rejected_by": row["rejected_by"],
                                 "work_items": items, "dry_run": True})
                continue
            try:
                _post_pr_comment(
                    pat, org, proj, repo_id, pr_id,
                    f"Rejected by {html.escape(who)}. The loop is abandoning this PR and "
                    f"putting the work item back in the queue; a new attempt will open a "
                    f"fresh PR. Branch `{html.escape(row['source'])}` is kept for reference.")
                _abandon_pr(pat, org, proj, repo_id, pr_id)
            except RuntimeError as e:
                failed.append({"pull_request_id": pr_id, "error": str(e)})
                print(f"Warning: could not abandon {tag}: {e}", file=sys.stderr)
                continue
            if not items:
                # Abandoned, but nothing to requeue: the PR was opened without
                # `--work-item`, so no item will ever come back for a second attempt.
                failed.append({"pull_request_id": pr_id,
                               "error": "rejected PR had no linked work item — abandoned, "
                                        "but nothing was requeued"})
                print(f"Warning: {tag} had no linked work item; nothing requeued.",
                      file=sys.stderr)
            back = []
            for num in items:
                try:
                    # A PR can link an item that lives in another project (a Target-Repo
                    # line crossing over), so the item says where it is.
                    item_proj, _wi = wi_locate(pat, org, num, proj)
                    comment(pat, org, item_proj, num,
                            f'PR <a href="{html.escape(row["url"])}">!{pr_id}</a> was '
                            f'<b>rejected</b> by {html.escape(who)} and abandoned. Back to '
                            f'<b>{html.escape(ready)}</b> — read the PR comments before '
                            f'redoing the change, and do not repeat the rejected approach.')
                    # The item was closed when the PR went up, and `ready_items` skips closed
                    # states: without this it would carry `ai-ready` and never be picked up.
                    # Before the tag, so it is never advertised as ready while still closed.
                    wi_reopen_state(pat, org, item_proj, num)
                    tags_update(pat, org, item_proj, num,
                                remove=[in_review, working], add=[ready])
                    back.append(num)
                except RuntimeError as e:
                    # The PR is already abandoned: an item left out of the queue here is
                    # stuck, so this has to surface as a failure, not a warning.
                    failed.append({"pull_request_id": pr_id, "work_item": num,
                                   "error": f"abandoned the PR but could not requeue "
                                            f"ADO-{num}: {e}"})
                    print(f"Warning: {tag}: could not requeue ADO-{num}: {e}",
                          file=sys.stderr)
            requeued.append({"pull_request_id": pr_id, "repository": row["repository"],
                             "url": row["url"], "source": row["source"],
                             "rejected_by": row["rejected_by"], "work_items": back})
            continue

        if row["approved_by"] and args.complete_approved:
            if args.dry_run:
                merged.append({**{k: row[k] for k in ("pull_request_id", "repository",
                                                      "url")},
                               "approved_by": row["approved_by"], "dry_run": True})
                continue
            try:
                res = _complete_pr(pat, org, proj, repo_id, pr_id, args.strategy)
                merged.append({"pull_request_id": pr_id, "repository": row["repository"],
                               "url": row["url"], "approved_by": row["approved_by"],
                               "status": res.get("status")})
            except RuntimeError as e:
                failed.append({"pull_request_id": pr_id, "error": str(e)})
                print(f"Warning: could not complete {tag}: {e}", file=sys.stderr)
            continue

        entry = {"pull_request_id": pr_id, "repository": row["repository"],
                 "url": row["url"], "votes": row["votes"]}
        (waiting if row["waiting_by"] else pending).append(entry)

    print(json.dumps({"merged": merged, "requeued": requeued, "pending": pending,
                      "waiting_for_author": waiting, "failed": failed,
                      "skipped_repositories": skipped},
                     indent=2, ensure_ascii=False))
    # A skipped repo may be holding a rejected PR that was neither abandoned nor requeued;
    # `cycle.ps1` only reads the exit code, so it has to be non-zero here too. (`failed`
    # entries are per-PR, hence the separate key.)
    if failed or skipped:
        sys.exit(1)


def cmd_pr_approve(args):
    """Votes on the PR: approve (10), approve-with-suggestions (5) or reject (-10)."""
    pat, org, proj = creds()
    scope = scoped_repos()
    proj = project_for_arg(args.repo, proj, getattr(args, "project", None), "pr-approve")
    info = repo_info(pat, org, proj, args.repo)
    url = _norm_repo(info.get("webUrl")) or args.repo
    if not in_scope(url, scope):
        sys.exit(f"pr-approve: '{info['name']}' is outside this session's repo scope "
                 f"(LOOP_REPOS). No vote was cast.")
    vote = {"approve": 10, "suggestions": 5, "wait": -5, "reject": -10}[args.vote]
    user_id = whoami(pat, org)
    _req("PUT", _url(org, proj, f"git/repositories/{info['id']}/pullrequests/"
                                f"{args.pr}/reviewers/{user_id}"),
         pat, body={"vote": vote})
    if args.comment:
        _post_pr_comment(pat, org, proj, info["id"], args.pr, args.comment)
    print(json.dumps({"pull_request_id": args.pr, "vote": args.vote,
                      "url": pr_web_url(org, proj, info["name"], args.pr)}))


def _post_pr_comment(pat, org, proj, repo_id, pr_id, text):
    post(pat, org, proj,
         f"git/repositories/{repo_id}/pullrequests/{pr_id}/threads",
         {"comments": [{"parentCommentId": 0, "content": text, "commentType": "text"}],
          "status": "closed"})


def cmd_pr_comment(args):
    pat, org, proj = creds()
    scope = scoped_repos()
    proj = project_for_arg(args.repo, proj, getattr(args, "project", None), "pr-comment")
    info = repo_info(pat, org, proj, args.repo)
    url = _norm_repo(info.get("webUrl")) or args.repo
    if not in_scope(url, scope):
        sys.exit(f"pr-comment: '{info['name']}' is outside this session's repo scope "
                 f"(LOOP_REPOS). Nothing was posted.")
    text = args.text
    if args.body_file:
        with open(args.body_file, encoding="utf-8") as f:
            text = f.read()
    _post_pr_comment(pat, org, proj, info["id"], args.pr, text or "")
    print(json.dumps({"pull_request_id": args.pr, "commented": True}))


def cmd_pr_complete(args):
    """Completes the PR now, or turns on auto-complete (--auto) to wait for the policies."""
    pat, org, proj = creds()
    scope = scoped_repos()
    proj = project_for_arg(args.repo, proj, getattr(args, "project", None), "pr-complete")
    info = repo_info(pat, org, proj, args.repo)
    url = _norm_repo(info.get("webUrl")) or args.repo
    if not in_scope(url, scope):
        sys.exit(f"pr-complete: '{info['name']}' is outside this session's repo scope "
                 f"(LOOP_REPOS). Nothing was completed.")
    repo_id = info["id"]

    if args.auto:
        _set_auto_complete(pat, org, proj, repo_id, args.pr, args.strategy)
        print(json.dumps({"pull_request_id": args.pr, "auto_complete": True,
                          "url": pr_web_url(org, proj, info["name"], args.pr)}))
        return

    res = _complete_pr(pat, org, proj, repo_id, args.pr, args.strategy)
    print(json.dumps({"pull_request_id": args.pr, "status": res.get("status"),
                      "merge_status": res.get("mergeStatus"),
                      "url": pr_web_url(org, proj, info["name"], args.pr)}))


def cmd_comment(args):
    pat, org, proj = creds()
    num = parse_id(args.id)
    proj, _wi = wi_locate(pat, org, num, proj,
                          scoped_projects(getattr(args, "project", None), default=proj))
    text = args.text
    if args.body_file:
        with open(args.body_file, encoding="utf-8") as f:
            text = f.read()
    comment(pat, org, proj, num, to_html(text or ""))
    print(json.dumps({"identifier": f"ADO-{num}", "commented": True}))


def cmd_finish(args):
    """Closes out the item's cycle: drops the queue tags and sets the final state.

    Called right after the PR is opened, so the board shows the item as done as soon as the
    loop's part is over; the merge's `transitionWorkItems` then finds it already there. A
    rejected PR is what takes it back out — `pr-triage` reopens the state before requeueing.
    `--keep-state` leaves the column alone (the old behaviour), for a caller that wants the
    item to stay in progress until the merge."""
    pat, org, proj = creds()
    num = parse_id(args.id)
    proj, _wi = wi_locate(pat, org, num, proj,
                          scoped_projects(getattr(args, "project", None), default=proj))
    ready, working, failed = tag_names()

    # `ready` goes too, not just `working`: an item whose loop is over must not be left in
    # the queue. It can still be carrying `ai-ready` — `/work-issue <id>` called directly
    # never claims anything, and a claim that failed leaves it there as well. Anything that
    # really needs another pass comes back through `fail --requeue` or `pr-triage`.
    tags_update(pat, org, proj, num, remove=[working, failed, ready],
                add=[t for t in (args.tag or []) if t])
    state = None
    if not args.keep_state:
        state = wi_set_state(pat, org, proj, num, args.state)
    if args.pr:
        comment(pat, org, proj, num,
                f'Loop finished. Pull Request: <a href="{html.escape(args.pr)}">'
                f'{html.escape(args.pr)}</a>')
    print(json.dumps({"identifier": f"ADO-{num}", "state": state,
                      "url": wi_url(num, org, proj)}, ensure_ascii=False))


def cmd_fail(args):
    """Releases the item when the run fails — without this it stays stuck in ai-working."""
    pat, org, proj = creds()
    num = parse_id(args.id)
    proj, _wi = wi_locate(pat, org, num, proj,
                          scoped_projects(getattr(args, "project", None), default=proj))
    ready, working, failed = tag_names()

    add = [ready] if args.requeue else [failed]
    if args.requeue:
        # Same reason as in `pr-triage`: a closed item is invisible to `ready_items`, so a
        # requeue that leaves the state alone would put it back in the queue on paper only.
        try:
            wi_reopen_state(pat, org, proj, num)
        except RuntimeError as e:
            print(f"Warning: ADO-{num} goes back to {ready} but stays closed, so the queue "
                  f"will not see it: {e}", file=sys.stderr)
    tags_update(pat, org, proj, num, remove=[working], add=add)
    body = to_html(args.reason or "The loop run failed (no details).")
    if args.log_url:
        link = html.escape(args.log_url)
        body += f'<br/>Log: <a href="{link}">{link}</a>'
    try:
        comment(pat, org, proj, num, body)
    except RuntimeError as e:
        print(f"Warning: did not comment the failure: {e}", file=sys.stderr)
    print(json.dumps({"identifier": f"ADO-{num}",
                      "requeued": bool(args.requeue),
                      "tag": add[0]}, ensure_ascii=False))


# ─── bug (hunter) ────────────────────────────────────────────────────────────

SEV_RANK = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}
DEFAULT_MIN_SEVERITY = "P2"
WI_TYPE_CANDIDATES = ("Bug", "Issue", "Task")


def fp_tag(fp):
    return f"fp-{re.sub(r'[^A-Za-z0-9_-]', '', fp)[:40]}"


def cmd_bug(args):
    """Creates a work item for a hunter finding, deduped by fingerprint."""
    pat, org, proj = creds()
    ready, _working, _failed = tag_names()
    bug_tag = os.environ.get("BUG_TAG") or os.environ.get("BUG_LABEL") or "bug"
    hunter_tag = os.environ.get("HUNTER_TAG") or os.environ.get("HUNTER_LABEL") or "ai-hunter"

    body = args.body
    if args.body_file:
        with open(args.body_file, encoding="utf-8") as f:
            body = f.read()
    body = body or "_(no body)_"

    # Severity floor: findings less severe than the floor are not created.
    min_sev = (os.environ.get("HUNTER_MIN_SEVERITY") or args.min_severity
               or DEFAULT_MIN_SEVERITY).strip().upper()
    sev = (args.severity or "").strip().upper()
    if sev in SEV_RANK and min_sev in SEV_RANK and SEV_RANK[sev] > SEV_RANK[min_sev]:
        print(json.dumps({"skipped": True, "identifier": None,
                          "reason": f"severity {sev} below the floor {min_sev}"}))
        return

    repo_url = _norm_repo(args.repo)
    if not repo_url:
        sys.exit(f"--repo must be an Azure Repo URL: {args.repo}")
    # The finding is filed on the board of the repo's OWN project — the hunter can be
    # sweeping any project in scope, and an item filed in the primary one would name a
    # repository that project does not have.
    proj = project_for_arg(repo_url, proj, getattr(args, "project", None), "bug")
    # Last line of defence for a scoped session: a hunt that wandered into a repo the user
    # did not select must not be able to file work items for it.
    scope = scoped_repos()
    if not in_scope(repo_url, scope):
        sys.exit(f"{repo_url} is outside this session's repo scope (LOOP_REPOS): "
                 f"{', '.join(sorted(scope))}")
    # A cross-repo finding's body IS its own `Target-Repo(s):` declaration (the hunter has
    # no `--repos` flag), and that list is what the item will actually resolve to — not
    # necessarily --repo, the repo the hunter happened to be running in. Checking only
    # --repo lets a scoped session file an item whose whole declared list sits outside
    # LOOP_REPOS, which is exactly the thing `bug` is meant to refuse.
    declared = _target_urls(body)
    ok, missing = in_scope_all(declared or [repo_url], scope)
    if not ok:
        sys.exit(f"{', '.join(missing)} {'is' if len(missing) == 1 else 'are'} outside "
                 f"this session's repo scope (LOOP_REPOS): {', '.join(sorted(scope))}")

    # Dedup: the fingerprint tag is exact and searchable in WIQL.
    tag = fp_tag(args.fingerprint)
    dup = wi_query(pat, org, proj, f"""
        SELECT [System.Id] FROM WorkItems
        WHERE [System.TeamProject] = @project
          AND [System.Tags] CONTAINS '{tag}'
          AND [System.State] NOT IN ({_states_clause()})
    """, top=5)
    if dup:
        ident = wi_id(dup[0])
        print(json.dumps({"skipped": True, "identifier": ident,
                          "reason": f"open duplicate {ident}",
                          "url": wi_url(dup[0]['id'], org, proj)}, ensure_ascii=False))
        return

    want_ready = args.ready or (os.environ.get("HUNTER_ALWAYS_READY", "").strip().lower()
                                in ("1", "true", "yes", "on"))
    tags = {tag, bug_tag, hunter_tag}
    if want_ready:
        tags.add(ready)

    # The body is what the filer wrote, and for a cross-repo finding that already IS a
    # `Target-Repo(s):` declaration (the hunter has no `--repos` flag: the body is the only
    # way to name several repos). In that case the generated line below must not be emitted —
    # it would sit ahead of the filer's list in text order and hijack position 0, making the
    # detection repo the provider of someone else's integration item (ADO-32). The detection
    # repo still needs to survive for provenance, the area path and the dedup tag, so it goes
    # in as prose that `_target_urls` cannot match ("Detected in", not "Target-Repo").
    if declared:
        repo_line = f"<b>Detected in:</b> {html.escape(repo_url)}<br/>\n"
    else:
        repo_line = f"<b>Target-Repo:</b> {html.escape(repo_url)}<br/>\n"
    description = (
        f"<!-- hunter:fp:{args.fingerprint} -->\n"
        f"<b>Severity:</b> {html.escape(args.severity)}<br/>\n"
        f"{repo_line}"
        f"<b>Source:</b> bug hunter loop<br/><br/>\n"
        f"{to_html(body)}\n"
    )

    if args.dry_run:
        print(json.dumps({"skipped": False, "dry_run": True, "title": args.title,
                          "tags": sorted(tags), "repo_url": repo_url,
                          "ready": want_ready}, ensure_ascii=False))
        return

    fields = {
        "System.Title": args.title[:255],
        "System.Description": description,
        "System.Tags": "; ".join(sorted(tags)),
    }
    area = area_for_repo(repo_url)
    if area:
        fields["System.AreaPath"] = area
    if sev in SEV_RANK:
        fields["Microsoft.VSTS.Common.Priority"] = SEV_RANK[sev] + 1

    types = [args.type] if args.type else list(WI_TYPE_CANDIDATES)
    created, last_err = None, None
    for t in types:
        for attempt_fields in ([fields, {k: v for k, v in fields.items()
                                         if k != "System.AreaPath"}]
                               if area else [fields]):
            ops = [{"op": "add", "path": f"/fields/{k}", "value": v}
                   for k, v in attempt_fields.items()]
            try:
                created = post(pat, org, proj,
                               f"wit/workitems/${urllib.parse.quote(t)}", ops,
                               ct="application/json-patch+json")
                break
            except RuntimeError as e:
                last_err = e
        if created:
            break
    if not created:
        sys.exit(f"Could not create the work item: {last_err}")

    num = created["id"]
    print(json.dumps({"skipped": False, "identifier": f"ADO-{num}", "id": num,
                      "url": wi_url(num, org, proj),
                      "type": (created.get("fields") or {}).get("System.WorkItemType"),
                      "ready": want_ready}, ensure_ascii=False))


# ─── CLI ─────────────────────────────────────────────────────────────────────

def build_parser():
    p = argparse.ArgumentParser(
        description="Orchestrator Azure DevOps integration",
        formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    SCOPE_HELP = ("Limit to this Azure Repo (repeatable). Default: the LOOP_REPOS "
                  "environment variable, else every repo.")
    PROJECT_HELP = ("Limit to this Azure DevOps project (repeatable, or one `;`/`,` "
                    "separated list). Default: the LOOP_PROJECTS environment variable, "
                    "else every project in ADO_PROJECTS.")
    PROJECT_ONE_HELP = ("Project to act in. Default: the one in the repo URL, else the "
                        "session's own (ADO_PROJECT / LOOP_PROJECTS).")

    def project_scope(parser):
        parser.add_argument("--project", action="append", default=[], help=PROJECT_HELP)
        return parser
    TOP_PRS_HELP = ("Cap on the PRs read (default 50). With a scope of several repos it is "
                    "a cap per repository: each one is asked separately, so no repo can "
                    "push another's PRs out of the page.")

    s = project_scope(sub.add_parser(
        "poll", help="Finds ai-ready items and triggers the worker pipeline"))
    s.add_argument("--repo", action="append", default=[], help=SCOPE_HELP)

    s = project_scope(sub.add_parser("next", help="Next work item (claims it)"))
    s.add_argument("--peek", action="store_true", help="Only peeks, does not claim")
    s.add_argument("--repo", action="append", default=[], help=SCOPE_HELP)

    s = project_scope(sub.add_parser("list", help="Lists work items as JSON (claims nothing)"))
    s.add_argument("--tag", action="append", default=[],
                   help="Only items carrying this tag (repeatable, AND)")
    s.add_argument("--type", default=None, help="Only this work item type (e.g. Bug)")
    s.add_argument("--all", action="store_true",
                   help="Also the closed ones (default: only open items)")
    s.add_argument("--top", type=int, default=200, help="Cap on the items returned")
    s.add_argument("--count", action="store_true", help="Print how many, not the items")
    s.add_argument("--repo", action="append", default=[], help=SCOPE_HELP)

    s = project_scope(sub.add_parser("claim", help="Claims an item (ai-ready -> ai-working)"))
    s.add_argument("id")

    s = project_scope(sub.add_parser("fetch", help="Writes ISSUE.md for a work item"))
    s.add_argument("--comments", type=int, default=10,
                   help="How many comments to include in ISSUE.md (0 = none)")
    s.add_argument("id", nargs="?")
    s.add_argument("--out", default=None)

    s = project_scope(sub.add_parser("resolve", help="Resolves a work item's repo"))
    s.add_argument("id")
    s.add_argument("--url-only", action="store_true")
    s.add_argument("--all", action="store_true",
                   help="Every target repo, one per line (an integration item has several)")

    s = project_scope(sub.add_parser(
        "projects", help="Projects the loop may act in (the ADO_PROJECTS list)"))
    s.add_argument("--all", action="store_true",
                   help="Every project of the organization, not just the configured ones "
                        "(what setup.ps1 offers you to choose from)")
    s.add_argument("--with-queue", action="store_true",
                   help="Adds repos and ai_ready: how much work each project is holding")
    s.add_argument("--names-only", action="store_true")

    s = project_scope(sub.add_parser("repos", help="Repos watched by the hunter"))
    s.add_argument("--with-queue", action="store_true",
                   help="Adds ai_ready: how many ready items resolve to each repo")
    s.add_argument("--all", action="store_true", help="All of the project's repos")
    s.add_argument("--url-only", action="store_true")

    s = sub.add_parser("git-setup", help="Configures the git credential for ADO")
    s.add_argument("--local", action="store_true", help="Local config instead of global")
    s.add_argument("--unset", action="store_true", help="Removes the credential")
    s.add_argument("--no-identity", dest="identity", action="store_false", default=True,
                   help="Don't touch user.name/user.email")

    s = sub.add_parser("clone-url", help="Authenticated clone URL (contains the PAT)")
    s.add_argument("repo")

    s = sub.add_parser("policy-ensure",
                       help="Ensures the min-approvers policy (the approval gate)")
    s.add_argument("--project", default=None, help=PROJECT_ONE_HELP)
    s.add_argument("--repo", default=None, help="Required unless --project-wide")
    s.add_argument("--project-wide", action="store_true",
                   help="Scope the gate to the project instead of one repo: it covers every "
                        "repository, including those created later, with nothing to run at "
                        "creation time. Requires --branch.")
    s.add_argument("--branch", default=None,
                   help="Default: dev if it exists, else the repo's default branch")
    s.add_argument("--min-approvers", type=int, default=1)
    s.add_argument("--check", action="store_true",
                   help="Only checks (exit 1 if there is no gate), creates nothing")
    s.add_argument("--autonomous", action="store_true",
                   help="Allow the creator's own vote to satisfy the approvers gate "
                        "(needed for AI_AUTONOMY=1 mode — use with care)")

    s = sub.add_parser("pr", help="Creates a Pull Request")
    s.add_argument("--project", default=None, help=PROJECT_ONE_HELP)
    s.add_argument("--repo", required=True)
    s.add_argument("--title", required=True)
    s.add_argument("--head", required=True)
    s.add_argument("--base", default="")
    s.add_argument("--body", default="")
    s.add_argument("--body-file", default=None,
                   help="Read the description from a file (wins over --body)")
    s.add_argument("--work-item", default=None)
    g = s.add_mutually_exclusive_group()
    g.add_argument("--auto-complete", action="store_true",
                   help="Default (unless ADO_AUTO_COMPLETE=0): merges once the approval "
                        "policy is satisfied. Never armed without a min-approvers policy.")
    g.add_argument("--no-auto-complete", action="store_true",
                   help="Leaves the PR for someone to complete by hand")
    s.add_argument("--strategy", default="squash",
                   choices=["squash", "noFastForward", "rebase", "rebaseMerge"])

    s = project_scope(sub.add_parser("pr-list", help="Lists PRs"))
    s.add_argument("--repo", action="append", default=[], help=SCOPE_HELP)
    s.add_argument("--status", default="active",
                   choices=["active", "completed", "abandoned", "all"])
    s.add_argument("--mine", action="store_true", help="Only those created by this PAT")
    s.add_argument("--branch-prefix", default=None)
    s.add_argument("--top", type=int, default=50, help=TOP_PRS_HELP)

    s = sub.add_parser("pr-approve", help="Votes on a PR")
    s.add_argument("--project", default=None, help=PROJECT_ONE_HELP)
    s.add_argument("--repo", required=True)
    s.add_argument("--pr", required=True, type=int)
    s.add_argument("--vote", default="approve",
                   choices=["approve", "suggestions", "wait", "reject"])
    s.add_argument("--comment", default=None)

    s = sub.add_parser("pr-comment", help="Comments on a PR")
    s.add_argument("--project", default=None, help=PROJECT_ONE_HELP)
    s.add_argument("--repo", required=True)
    s.add_argument("--pr", required=True, type=int)
    s.add_argument("--text", default=None)
    s.add_argument("--body-file", default=None)

    s = sub.add_parser("pr-complete", help="Completes (merges) a PR")
    s.add_argument("--project", default=None, help=PROJECT_ONE_HELP)
    s.add_argument("--repo", required=True)
    s.add_argument("--pr", required=True, type=int)
    s.add_argument("--auto", action="store_true", help="Turns on auto-complete and exits")
    s.add_argument("--strategy", default="squash",
                   choices=["squash", "noFastForward", "rebase", "rebaseMerge"])

    s = project_scope(sub.add_parser(
        "pr-triage",
        help="Acts on the human votes (merges approved, requeues rejected)"))
    s.add_argument("--repo", action="append", default=[], help=SCOPE_HELP)
    s.add_argument("--branch-prefix", default=None,
                   help="Only PRs from branches with this prefix (e.g. ado-)")
    s.add_argument("--any-author", action="store_true",
                   help="Also PRs not created by this PAT (default: only the loop's)")
    s.add_argument("--complete-approved", action="store_true",
                   help="Completes what a human approved (auto-complete usually did it)")
    s.add_argument("--strategy", default="squash",
                   choices=["squash", "noFastForward", "rebase", "rebaseMerge"])
    s.add_argument("--dry-run", action="store_true")
    s.add_argument("--top", type=int, default=50, help=TOP_PRS_HELP)

    s = project_scope(sub.add_parser("comment", help="Comments on a work item"))
    s.add_argument("id")
    s.add_argument("--text", default=None)
    s.add_argument("--body-file", default=None)

    s = project_scope(sub.add_parser("finish", help="Closes out the item (final state + tags)"))
    s.add_argument("id")
    s.add_argument("--state", default=None,
                   help="Explicit final state (default: the type's own Completed state)")
    s.add_argument("--keep-state", action="store_true",
                   help="Only clears the tags, leaves the item in progress")
    s.add_argument("--pr", default=None, help="PR URL to record on the item")
    s.add_argument("--tag", action="append", default=[])

    s = project_scope(sub.add_parser("fail", help="Releases the item after a failure"))
    s.add_argument("id")
    s.add_argument("--reason", default=None)
    s.add_argument("--log-url", default=None)
    s.add_argument("--requeue", action="store_true",
                   help="Goes back to ai-ready instead of ai-failed")

    s = sub.add_parser("bug", help="Creates a bug/enhancement work item (hunter)")
    s.add_argument("--project", default=None, help=PROJECT_ONE_HELP)
    s.add_argument("--repo", required=True)
    s.add_argument("--title", required=True)
    s.add_argument("--fingerprint", required=True)
    s.add_argument("--severity", default="P2")
    s.add_argument("--body", default=None)
    s.add_argument("--body-file", default=None)
    s.add_argument("--type", default=os.environ.get("WORK_ITEM_TYPE") or None)
    s.add_argument("--ready", action="store_true")
    s.add_argument("--dry-run", action="store_true")
    s.add_argument("--min-severity", default=None)

    s = sub.add_parser("create-repo",
                       help="Creates a new Git repository in the project")
    s.add_argument("--project", default=None, help=PROJECT_ONE_HELP)
    s.add_argument("--name", required=True,
                   help="Repository name (no spaces; use hyphens)")
    s.add_argument("--url-only", action="store_true",
                   help="Print only the clone URL")
    s.add_argument("--bare", action="store_true",
                   help="Skip repo-init: leave the repo with no commit and no branches")
    _add_gate_model_args(s)

    s = sub.add_parser("repo-init",
                       help="Gives a repo the gate branch shape (main/dev/integrations)")
    s.add_argument("--project", default=None, help=PROJECT_ONE_HELP)
    s.add_argument("--repo", required=True, help="Repo URL or name")
    s.add_argument("--create", action="store_true",
                   help="Create the repository first if it does not exist")
    s.add_argument("--check", action="store_true",
                   help="Only report the drift (exit 1 if any), change nothing")
    _add_gate_model_args(s)

    s = sub.add_parser("promote",
                       help="Opens the promotion PR (dev -> integrations -> main)")
    s.add_argument("--project", default=None, help=PROJECT_ONE_HELP)
    s.add_argument("--repo", required=True)
    s.add_argument("--head", default="dev", help="Branch being promoted (default: dev)")
    s.add_argument("--base", default="integrations",
                   help="Branch it is promoted into (default: integrations)")
    s.add_argument("--title", default="")
    s.add_argument("--body", default="")
    s.add_argument("--no-auto-complete", action="store_true",
                   help="Leave the PR for someone to complete by hand")
    s.add_argument("--strategy", default="noFastForward",
                   choices=["noFastForward", "squash", "rebase", "rebaseMerge"],
                   help="Default noFastForward: a promotion keeps its commits")

    s = project_scope(sub.add_parser(
        "repo-audit", help="Sweeps every repo in scope for gate-model drift"))
    s.add_argument("--repo", action="append", default=[], help=SCOPE_HELP)
    s.add_argument("--fix", action="store_true",
                   help="Repair the drift instead of only reporting it")
    _add_gate_model_args(s)

    return p


def _add_gate_model_args(s):
    s.add_argument("--branches", default=",".join(GATE_BRANCHES),
                   help=f"Gate branches to ensure (default: {','.join(GATE_BRANCHES)})")
    s.add_argument("--default", default=GATE_DEFAULT,
                   help=f"Trunk / default branch (default: {GATE_DEFAULT})")


HANDLERS = {
    "poll": cmd_poll, "next": cmd_next, "list": cmd_list, "claim": cmd_claim,
    "fetch": cmd_fetch, "resolve": cmd_resolve,
    "projects": cmd_projects, "repos": cmd_repos, "git-setup": cmd_git_setup, "clone-url": cmd_clone_url,
    "policy-ensure": cmd_policy_ensure,
    "pr": cmd_pr, "pr-list": cmd_pr_list, "pr-approve": cmd_pr_approve,
    "pr-comment": cmd_pr_comment, "pr-complete": cmd_pr_complete,
    "pr-triage": cmd_pr_triage,
    "comment": cmd_comment, "finish": cmd_finish, "fail": cmd_fail, "bug": cmd_bug,
    "create-repo": cmd_create_repo,
    "repo-init": cmd_repo_init, "repo-audit": cmd_repo_audit, "promote": cmd_promote,
}


def main():
    args = build_parser().parse_args()
    try:
        HANDLERS[args.cmd](args)
    except RuntimeError as e:                 # API errors become a message, not a traceback
        sys.exit(str(e))


if __name__ == "__main__":
    main()
