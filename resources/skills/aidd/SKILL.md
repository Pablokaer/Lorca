---
name: aidd
description: AIDD, the AI-Driven Development loop for Azure DevOps. Takes ai-ready work items from Azure Boards, implements them with coder/test-runner/code-reviewer roles and opens a linked PR; also hunts bugs, triages PR votes and onboards repos. Run inside a local clone whose remote is Azure Repos, it finds that repo's work items and works them there. Use for "AIDD", "/aidd", "work the issues of this repo", /next-issue, /work-issue ADO-42, /hunt-bugs, "run the AI loop/cycle", "work the ai-ready queue", "hunt bugs in this Azure repo", or any request to drive Azure DevOps work items to PRs.
---

# AIDD — AI-Driven Development loop for Azure DevOps

This skill is the **brain** of an AI development loop on Azure DevOps. It never holds product
code. It pulls a work item tagged `ai-ready`, finds the Azure Repo that item belongs to, runs a
write → test → review loop in a temporary clone of that repo, and opens a Pull Request **linked
to the work item**. The only human act is the vote on the PR: **Approve** merges it
(auto-complete + a min-approvers policy), **Reject** sends the item back to the queue with the
rejection recorded.

```
ADO work item (tag ai-ready) ── Target-Repo / area path ──► Azure Repo
        │
        ▼
claim → clone to temp dir → coder → test-runner → code-reviewer (until green + APPROVED)
        → commit → push branch → PR linked to the item (auto-complete armed)
        │
        ▼
human Approve → merge          human Reject → pr-triage requeues the item as ai-ready
```

## 0. Which mode?

Run this first, from the folder Claude was started in:

```bash
"$SKILL_DIR/scripts/local-env"        # JSON if this is a clone of an Azure Repo, error otherwise
```

- **Local repo mode** — it printed a repo (Claude is running inside a local clone whose remote
  is Azure Repos). This is the default whenever it applies: **that repo is the target repo**.
  Never ask the user which repo to use and don't require a repo URL in any command — the remote
  gives the org, project and repo, the session is scoped to it, and it becomes the default
  target (`DEFAULT_TARGET_REPO`) of every work item of its project that doesn't name another
  repo. Its work items are listed and worked, and the code is written in a git worktree of that
  clone. Do the setup in §1 (skip the `.env`
  org/project — the remote supplies them; existing git access usually makes a PAT unnecessary), then follow
  **`references/local-repo-mode.md`**, which overrides the clone/cleanup steps of the
  workflows in §3.
- **Orchestrator mode** — it failed (not in a git repo, or no Azure remote). Work from `.env`
  and the workflows in §3 as written, cloning each target repo into a temp dir.

`$SKILL_DIR` is the folder holding this SKILL.md (in Claude Code it is shown as the skill's base
directory when the skill loads; typically `~/.claude/skills/aidd` or
`<repo>/.claude/skills/aidd`).

## 1. Session setup (do this first, every session)

Everything talks to Azure DevOps through **one CLI bundled with this skill**:
`scripts/ado` (a portable launcher for `scripts/ado.py`; needs Python 3.8+ and git).

```bash
SKILL_DIR="<absolute path of this skill's folder>"   # the folder holding this SKILL.md
export ADO="$SKILL_DIR/scripts/ado"
chmod +x "$SKILL_DIR"/scripts/ado "$SKILL_DIR"/scripts/py "$SKILL_DIR"/scripts/hooks/*.sh 2>/dev/null
```

**Workspace (`ORCHESTRATOR_ROOT`).** `ado.py` reads `.env` and `ado-repo-map.json` from
`$ORCHESTRATOR_ROOT`. The skill folder itself may be read-only, so keep those two files in a
workspace the user owns:

1. If `ORCHESTRATOR_ROOT` is already set, use it.
2. Else, if the current directory has a `.env` containing `ADO_PAT` (e.g. a clone of the
   original AIDrivenDevelopment repo), use the current directory.
3. Else use `~/.aidd` (create it). If an older `~/.ado-ai-loop` workspace exists and `~/.aidd`
   doesn't, use that one instead, so an existing `.env` keeps working.

```bash
if [ -z "$ORCHESTRATOR_ROOT" ]; then
  ORCHESTRATOR_ROOT="$HOME/.aidd"
  [ ! -d "$ORCHESTRATOR_ROOT" ] && [ -d "$HOME/.ado-ai-loop" ] && ORCHESTRATOR_ROOT="$HOME/.ado-ai-loop"
fi
export ORCHESTRATOR_ROOT
mkdir -p "$ORCHESTRATOR_ROOT"
[ -f "$ORCHESTRATOR_ROOT/ado-repo-map.json" ] || cp "$SKILL_DIR/assets/ado-repo-map.json" "$ORCHESTRATOR_ROOT/"
```

**Credentials — reuse existing access first.** A PAT is **not** required when the machine
can already reach the organization. Check before asking for anything:

```bash
"$SKILL_DIR/scripts/ado-auth" --org "$ADO_ORG"     # JSON: source + user, never the secret
```

When `ADO_PAT` is not set, every `"$ADO"` call looks for access in this order and uses the
first one Azure DevOps accepts (each is verified against the org; nothing is printed, logged
or saved to disk; no sign-in window or prompt is ever opened):

1. `SYSTEM_ACCESSTOKEN` — inside an Azure Pipelines job;
2. `AZURE_DEVOPS_EXT_PAT` — the Azure CLI devops extension's PAT;
3. the **git credential helper** — whatever `git fetch`/`git push` already use for
   `dev.azure.com` (e.g. Git Credential Manager after one sign-in), so an agent that already
   pushes to the repo needs nothing else;
4. the **Azure CLI** login — `az login` (an Entra token for Azure DevOps).

If `ado-auth` says `"ok": true`, say in one line where access comes from (e.g. "using your
Git Credential Manager sign-in as Pablo") and carry on — do **not** ask for a PAT. Work-item,
PR and policy calls then run with that user's own permissions; if one fails with 401/403, report
which permission is missing rather than asking for a new key.

Only if it says `"ok": false` (its `tried` list says why): suggest the cheapest fix first —
one `git fetch` in a clone of that org through Git Credential Manager, or `az login` — and
mention a PAT only as the alternative. For a PAT, copy `assets/env.example` to
`$ORCHESTRATOR_ROOT/.env` and ask the user to fill in `ADO_PAT` themselves (never ask them to
paste it into the chat, never print it, never write it into a log, a commit or `git remote`).
PAT scopes: Work Items (Read, write & manage), Code (Read & write), Pull Request Contribute,
Project and Team (Read, write & manage — creates the approval policy), Build (Read & execute —
only for `poll`). `ADO_AUTH_SOURCES=git,az` restricts/reorders the lookup; `none` requires a PAT.

Besides access, the orchestrator mode needs `ADO_ORG` and `ADO_PROJECT` (optional
`ADO_PROJECTS=a;b;c` — `;` or `,`, never spaces) in the environment or `.env`; local repo mode
takes both from the git remote.

**Verify the chain** (claims nothing):

```bash
"$ADO" projects --with-queue
"$ADO" next --peek
```

If a command exits listing missing variables, report that and stop — don't try another path.

**Reading the references.** The workflow files in `references/` were written for the original
repo, where the CLI was `scripts/ado`. In this skill, every `"$ADO" …` in them is the bundled
CLI, `"$ORCHESTRATOR_ROOT"` is the workspace, and `$ARGUMENTS` means the item id / repo URL the
user gave you.

## 2. Golden rules

- **Everything goes through `"$ADO"`.** Never use `gh`, the GitHub API, or any tracker other
  than Azure Boards. Never call `python scripts/ado.py` directly (interpreter names differ on
  Windows/macOS); the launcher resolves it.
- **Unattended once started.** Invoking a loop workflow *is* the authorization to run it to the
  end: no questions, no confirmations, no option menus. Ambiguity → documented default (PR mode,
  base `dev` if it exists else the default branch, branch `ado-<n>-<slug>`) noted in the final
  report. The only legitimate stops: nothing ready (`NONE`), an item whose repo can't be
  resolved, or a genuinely unrecoverable failure (then give the item back with `fail`).
- **Work in a temp clone** (`mktemp -d`), never in the workspace or the skill folder, and always
  delete it at the end.
- **Never merge by hand and never vote on your own PR** (except the explicit `AI_AUTONOMY=1`
  path described in `references/work-issue.md`).
- **Scope variables only narrow.** `LOOP_PROJECTS` (subset of `ADO_PROJECTS`) and `LOOP_REPOS`
  (repo URLs) bound every command. Never unset or widen them once a session set them.
- **The PR link is what closes the item.** In Azure DevOps there is no magic word: only
  `"$ADO" pr --work-item <n>` links it. Verify `work_item` is not `null` in the output.
- **Commits** in target repos go out under the git identity already configured on the machine;
  never override it and never add co-author or "generated by" lines.
- The tests pass before every commit/push (the `test-runner` role enforces it; see §6 for the
  optional hard gate).

## 3. Workflows — pick by the user's request

| Request | Do this |
| --- | --- |
| inside a local clone: "work the issues", "run the loop here", "what's ready for this repo?" | `references/local-repo-mode.md` (identify this repo's items, then drain the queue or work the ones named). |
| "next issue", `/next-issue`, "work the queue" | Follow `references/next-issue.md` (no id → queue path; with an id → claim that item). It then runs the work-issue procedure. |
| "work ADO-42", `/work-issue 42 [repo-url]` | Follow `references/work-issue.md` (single-repo flow, or MULTI-REPO MODE when the item has `Target-Repos:`). |
| "hunt bugs", `/hunt-bugs [repo-url]` | Follow `references/hunt-bugs.md`. Filters: `references/hunter-filters.md`. |
| "run the cycle / a full pass" | §4 below. |
| "act on my PR votes" | `"$ADO" pr-triage --complete-approved [--repo <url> …]` |
| "add/onboard a repo" | §5 below. |
| "what would the loop do with ADO-42?" | `"$ADO" resolve ADO-42`, `"$ADO" list`, `"$ADO" next --peek` (all read-only). |

### Roles (the subagents)

The loop is built from role prompts in `references/agents/`:

| Role | File | Used by | Model hint |
| --- | --- | --- | --- |
| `coder` | coder.md | work-issue | sonnet |
| `test-runner` | test-runner.md | work-issue | haiku |
| `code-reviewer` | code-reviewer.md | work-issue (must end with `APPROVED`) | sonnet |
| `multi-repo-planner` | multi-repo-planner.md | work-issue, multi-repo | opus |
| `bug-scout` | bug-scout.md | hunt-bugs | sonnet |
| `repro-runner` | repro-runner.md | hunt-bugs | sonnet |
| `triage-reviewer` | triage-reviewer.md | hunt-bugs | sonnet |

When a workflow says "use the `X` subagent/role": if the project already defines that agent
(e.g. `.claude/agents/X.md` in the folder Claude was started from), use it. Otherwise, if a
subagent tool is available (e.g. the
Agent tool), launch a fresh agent whose prompt is the body of `references/agents/X.md` (skip its
frontmatter) followed by the concrete context — working directory, ISSUE.md path or content,
repo URL, `$HUNT_TMP`, and the `"$ADO"`/`ORCHESTRATOR_ROOT` values. Respect the role's tool
limits (reviewer, scout, test-runner and triage are read-only on code). If no subagent tool
exists, play the roles yourself in sequence, but keep them separate: re-read the diff from
scratch for the review and don't let the coder's reasoning stand in for the reviewer's.

## 4. A full cycle pass

What the original `cycle.ps1` runs per pass, over the repos in scope (all of
`"$ADO" repos --all --url-only`, or the ones the user named — export them as `LOOP_REPOS`,
`;`-separated):

1. **Repo shape:** for each repo `"$ADO" repo-init --repo <url>` (creates `main`/`dev`/
   `integrations` if missing; idempotent; report any `rejected`). Must run before step 2.
2. **Approval gate:** for each repo `"$ADO" policy-ensure --repo <url> --min-approvers 1`. A
   failure means that repo's PRs will sit open until completed by hand — report it.
3. **Votes:** `"$ADO" pr-triage --branch-prefix ado- --complete-approved --repo <url> …` —
   approved PRs merge, rejected ones are abandoned and their items requeued (before step 4, so
   a rejected item can be retried in this same pass).
4. **Fix:** the `next-issue` workflow (one item).
5. **Hunt** (only if the user asked for the full mode): `hunt-bugs` once **per repo**, with
   `HUNTER_ALWAYS_READY=1` so proven findings are born `ai-ready` and feed the next pass.

Modes: `issues` = steps 1–4, `hunt` = 1–3 + 5, `full` = all. Repeat for the number of passes
the user asked for; stop early when `next` prints `NONE` and the hunt files nothing.

## 5. Onboarding a repository

An item lands in a repo by, in order: a plain `Target-Repo: <url>` line in its description
(`Target-Repos: <a>, <b>` for integration items — provider first), then `ado-repo-map.json`
in the workspace (`"Area\\Path": "<repo url>"`, longest whole-segment prefix wins), then — in
local repo mode — **the local clone**, unless the area path's second segment is the name of
another repo that exists in the project, and finally the convention `Project\Repo` →
`_git/Repo`. So inside a clone, items with a root or team area path (`AI`, `AI\Payments Team`)
are worked right there with no configuration. To bring a new repo under the loop:

```bash
"$ADO" create-repo --name my-new-repo        # only if it doesn't exist (also runs repo-init)
"$ADO" repo-init --repo my-new-repo           # main + dev + integrations branches
"$ADO" policy-ensure --repo my-new-repo       # the min-approvers gate
"$ADO" repos --all --with-queue               # confirm it shows up
```

`"$ADO" repo-audit [--fix]` sweeps every repo for missing branches;
`"$ADO" policy-ensure --project-wide --branch main` gates every repo, present and future.

## 6. CLI reference

| I need… | Command |
| --- | --- |
| projects in scope | `"$ADO" projects [--all] [--with-queue]` |
| next item (and claim it) | `"$ADO" next` (`--peek` claims nothing) |
| the board (claims nothing) | `"$ADO" list` |
| repos (+ queue size) | `"$ADO" repos --all --with-queue` |
| claim one item | `"$ADO" claim <id>` |
| write `ISSUE.md` | `"$ADO" fetch <id>` |
| an item's target repo(s) | `"$ADO" resolve <id> [--url-only \| --all]` |
| authenticate git for dev.azure.com | `"$ADO" git-setup` |
| open a linked PR | `"$ADO" pr --repo … --title … --head … --work-item <n> --body …` |
| list PRs | `"$ADO" pr-list --repo <url>` |
| promote a train | `"$ADO" promote --repo … --head dev --base integrations` |
| comment on an item | `"$ADO" comment <id> --text "…"` |
| release after success | `"$ADO" finish <id> --tag ai-in-review --pr "<url>"` |
| release after failure | `"$ADO" fail <id> --reason "…"` (`--requeue` if transient) |
| file a hunter finding | `"$ADO" bug --repo … --title … --fingerprint … --severity P0..P3 --body-file …` |

Run `"$ADO" <subcommand> --help` for every flag. Tags: `ai-ready` → `ai-working` (claimed,
state moves to in-progress) → `ai-in-review` (PR open, item in its done state) or `ai-failed`.
All tags, states, hunter filters and scope variables are configurable in `.env` — see
`assets/env.example`.

**Optional hard commit gate.** `scripts/hooks/pre-push-check.sh` is a Claude Code `PreToolUse`
hook for Bash that blocks `git commit`/`git push` unless the cloned repo's tests pass
(`format-after-edit.sh` is the matching `PostToolUse` formatter). Add them to the user's Claude
Code settings only if they ask; point the commands at the absolute paths in this skill.

## 7. What else is bundled

- `references/system.md` — the original full system description (cycle, tags, conventions,
  validation layers). Read it when a detail isn't covered above.
- `references/pipelines.md` — Azure Pipelines setup (`ai-loop` variable group, poll/work
  pipelines). Pipeline YAMLs in `assets/azure-pipelines/`; target-repo CI/PR-validation
  templates in `assets/templates/ado/` (the PR-validation one calls
  `scripts/validate_pr_ado.py`).
- `scripts/ado-auth` (`ado_auth.py`) — finds and verifies the Azure DevOps access the machine
  already has (pipeline token, git credential helper, `az login`), used by `ado.py` whenever
  `ADO_PAT` is absent.
- `scripts/local-env` (`local_context.py`) — detects the Azure Repos remote of the current clone
  and prints the session scope (`--shell` for exports, `--extra-repo` for integration items).
- `assets/powershell/` — the original interactive PowerShell runners (`setup.ps1`,
  `cycle.ps1`, menus) and their guide. They expect the original repo layout
  (`scripts/ado.py` and `.claude/` at the root), so use them from a clone of
  AIDrivenDevelopment, not from this folder.
