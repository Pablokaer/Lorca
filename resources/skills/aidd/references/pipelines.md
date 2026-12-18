# Orchestrator setup and operation (Azure DevOps)

`AiAgent` is the brain. It never holds product code — it carries work items through to PRs
in **other** Azure Repos repositories.

## The cycle

Nothing here starts on its own. Both pipelines are manually triggered — there is no
`schedules:`, so no run begins unless someone asks.

```
ADO work item (ai-ready tag, with a resolvable repository)
        │
        ▼
Orchestrator - poll ADO   (manual trigger)
   · ado.py poll finds the ai-ready items (those not already ai-working)
   · resolves each one's Azure Repo (description → ado-repo-map.json → area path)
   · claims the item (ai-ready → ai-working) and ONLY THEN fires the worker
   · item with no repository → not fired, stays ai-ready, commented once
        │
        ▼
Orchestrator - work ADO item
   · checks out THIS repo (loads .claude + scripts)
   · ado.py git-setup     → git credential for dev.azure.com
   · ado.py claim         → ai-ready → ai-working (no-op if the poll already claimed it)
   · ado.py fetch         → writes ISSUE.md (includes the resolved Target-Repo)
   · claude -p "/work-issue <id> <repo_url>"
        - clones the TARGET repo into a temporary directory
        - coder → test-runner → code-reviewer, until green + APPROVED
        - commit, push branch, PR with --work-item <n>
   · success → ado.py finish --tag ai-in-review
               (drops ai-working AND ai-ready: a finished item leaves the queue,
                and the item goes to its done state — the loop's part is over)
   · failure → ado.py fail   (drops ai-working, marks ai-failed, comments the log)
        │
        ▼
PR merge in Azure Repos → transitionWorkItems (the item is already Done)
PR rejected → ado.py pr-triage reopens it (New) and puts it back as ai-ready
```

The only recurring human input: **creating and prioritizing work items**.

## Repository per area path (configure once)

The target repo belongs to the **area path**, not to the item. Resolution order
(`"$ADO" resolve`):

1. `Target-Repo: <url>` in the **work item description** — per-item override;
2. `ado-repo-map.json` at the root of this repo: `{ "<Area Path>": "<url>" }`, longest
   prefix wins (whole area segments only);
3. Convention: area path `Project\Backend` → `https://dev.azure.com/<org>/<proj>/_git/Backend`.

Check what the loop would use:

```
"$ADO" resolve ADO-42
# {"identifier": "ADO-42", "repo_url": "https://dev.azure.com/finperiti/employees/_git/backend-api", "source": "ado-repo-map.json ('employees\\Backend')"}
```

If nothing resolves, the item is **not worked**: the poller leaves it `ai-ready`, comments
once on the item, and `/next-issue` reports it under `blocked`.

## Work item convention (mandatory)

Every item the loop should pick up must:

1. Have the **`ai-ready`** tag;
2. Not be in a closed state (`Closed`, `Resolved`, `Done`, `Removed`, `Completed`);
3. Resolve to a repository (see above);
4. Optionally say "direct commit" if you want a push instead of a PR.

Flow tags: `ai-ready` → `ai-working` (claimed) → `ai-in-review` (PR opened) and, on failure,
`ai-failed`. None of them need to be created beforehand — in Azure DevOps tags come into
existence on first use.

The **state follows the tag**, so the board isn't a wall of New items:

| Tag | State | Set by |
| --- | --- | --- |
| `ai-working` | the type's `InProgress` state (`In progress`, `Doing` for a Task) | `next` / `claim` / `poll` |
| `ai-in-review` | the type's `Completed` state (`Completed` here, `Closed` in Agile) | `finish` |
| back to `ai-ready` | the type's `Proposed` state (`New`) | `pr-triage` on a rejection, `fail --requeue` |

The names are never guessed: the item's **type** is asked which of its states is in each
category, with `WORKING_STATE` / `DONE_STATE` / `READY_STATE` as overrides. A claim never
fails over the column — if the process refuses the transition the item keeps its state and
the run carries on — and it never touches a completed or cancelled item. The reopen is the
one that must not fail silently: `ready_items` skips closed states, so an item requeued
while still `Completed` would never be picked up. `pr-triage` reports it under `failed`.

The tags are a **hand-off, not an accumulation**: claiming replaces `ai-ready` with
`ai-working`, and finishing removes both. If an item ever shows two of them at once it will be
worked twice, so `ado.py` now rejects a tag write that didn't remove what it was told to
remove (ADO's `add` operation on `System.Tags` merges instead of overwriting and answers 200 —
that is what used to let it happen). `"$ADO" claim <id>` repairs an item stuck with both.

## Stack-agnostic loop

The subagents detect the target's stack:
- `.sln`/`.csproj` → .NET (`dotnet build`/`test`/`format`)
- `package.json` → Node (`npm test` / build)
- `pyproject.toml`/`requirements.txt` → Python (`pytest`)
- static `*.html` only → no build; well-formedness check

The pipeline's `ubuntu-latest` image installs .NET 10, Node 20 and Python 3.12; extend it
for other stacks.

## Initial setup (once)

### 1. Where the pipelines live

The pipelines under `azure-pipelines/` must exist **as pipelines in Azure DevOps**. This
repo is hosted on GitHub, so pick a path:

- **A (recommended):** mirror/move this repo to the org's Azure Repos and create both
  pipelines from the YAMLs.
- **B:** create the pipeline in ADO pointing at the GitHub repo (Pipelines → New pipeline →
  GitHub → authorize the service connection → Existing YAML).

After creating `Orchestrator - work ADO item`, note its **numeric id** (it appears in the
URL `.../_build?definitionId=<id>`): that is the `ADO_WORK_PIPELINE_ID` the poll requires.

### 2. PAT

Azure DevOps → User settings → Personal access tokens. Minimum scopes:

| Scope | What for |
| --- | --- |
| Work Items — Read, write & manage | read the queue, swap tags, comment, create bugs |
| Code — Read & write | clone and push to the target repo |
| Code — Pull Request Contribute | create a PR, vote, complete |
| Build — Read & execute | let the poll trigger the worker pipeline |
| Project and Team — Read, write & manage | create the min-approvers policy, i.e. the human-approval gate (`"$ADO" policy-ensure`) |

Without that last scope the policy cannot be created, and `"$ADO" pr` will refuse to arm
auto-complete rather than open a PR that would merge itself — the PRs simply stay open until
someone completes them by hand.

### 3. `ai-loop` variable group

Pipelines → Library → + Variable group → name it `ai-loop`, and grant access to both
pipelines:

| Variable | Value | Secret |
| --- | --- | --- |
| `ADO_PAT` | the PAT above | ✅ |
| `ADO_ORG` | e.g. `finperiti` | |
| `ADO_PROJECT` | the primary project, e.g. `employees` | |
| `ADO_PROJECTS` | every project the loop may act in, `;` separated (optional — absent means just `ADO_PROJECT`) | |
| `ADO_WORK_PIPELINE_ID` | id of the work pipeline | |
| `ANTHROPIC_API_KEY` | Claude key for the headless run | ✅ |
| `ADO_REQUEUE_ON_FAILURE` | `1` to return the item to the queue when the run fails (optional) | |

> A secret variable is **not** expanded as `$(VAR)` inside a script — that's why every
> secret here is mapped under `env:` and read as `$VAR`. If you edit the YAMLs, keep that
> pattern.

### 4. Local (to test without the cloud)

```
powershell -ExecutionPolicy Bypass -File .\.claude\commands\setup.ps1   # Windows
pwsh -File ./.claude/commands/setup.ps1                                 # macOS (pwsh 7)
```

It asks for `ADO_PAT`, `ADO_ORG` and the **list of projects** the loop may act in (in that
order — the projects are picked from a list of the organization's), shows a review table
before writing `.env`, and ends by calling `"$ADO" repos` — so a bad PAT or a missing
scope shows up right there. Full guide: [`SETUP.md`](SETUP.md). Doing it by hand is the same
thing: `cp .env.example .env` and fill in the values.

With several projects configured, the poll reads every board and tells each dispatched run
which project its item came from (the `project` template parameter of the work pipeline).

`ado.py` reads `.env` on its own; you don't need to export anything. To confirm the queue
answers: `"$ADO" next --peek`.

## Running

- **Batch (cloud):** create the `ai-ready` work items and trigger **Orchestrator - poll ADO**
  when you want them worked. No schedule: they wait in the queue.
- **One item at a time (cloud):** run **Orchestrator - work ADO item** with the parameter
  `issue = ADO-42` (leave `repo_url` empty to resolve via the area path).
- **Local:** open Claude Code in this repo and run `/next-issue` or `/work-issue ADO-42`.
  Requires a filled-in `.env` and a logged-in `claude`.
- **Continuous local:** `.claude/commands/ado-watch.ps1` (fixing only) or `cycle.ps1`
  (approval gate → PR triage → fix → hunt every repo). The cycle never blocks: your only job
  is voting Approve/Reject on the PRs. See [`POWERSHELL.md`](POWERSHELL.md).

## CI for this repository (dev → main)

`azure-pipelines/ci.yml` is the orchestrator's own gate, and it is thin on purpose: it installs
Python, installs `requirements-dev.txt`, and calls **`scripts/ci`**. Everything it checks lives
in `scripts/ci.py` — syntax, the cross-platform invariants, a `"$ADO" --help` smoke test, a
parse of every `.ps1`, and the unit suite. Run `scripts/ci` before pushing and you have already
run CI.

On a green run of a real push to `dev` (never a PR build), the last step **fast-forwards `main`**
to that commit. Nothing is pushed to `main` by hand, and a divergence is refused rather than
forced. Two things have to be granted once, or the promote step is the only thing that fails:
the build identity needs **Contribute** on the repository, and `main` must not have a policy
requiring a pull request. Step by step in the file's header.

## PR validation in the target repo (optional)

In Azure DevOps, PR validation is a **branch policy**, not a file delivered into the repo.
Copy `templates/ado/pr-validate.yml` into the target repo, create the pipeline and wire it
up under Repos → Branches → policies → Build validation. Step by step in the template's
header.

## CI in the target repo (optional)

Same shape, one layer earlier: `templates/ado/ci.yml` builds and tests the repo instead of
reviewing its diff. It is a **.NET + Cake Frosting** template — the YAML only installs the
SDK pinned in `global.json`, restores the local tools and runs the Cake `CI` target, so the
build a person runs locally and the build the gate runs are the same code. Copy it to
`azure-pipelines/ci.yml`, create the pipeline, and add it as a second Build validation
policy if a red build should block the merge. Step by step in the template's header.

## Migrating to event-driven (optional)

To react immediately instead of polling, create a **Service hook** in the project (Project
settings → Service hooks) on the *Work item updated* event, filtered by the `ai-ready` tag,
pointing at an Azure Function/Logic App that calls the work pipeline's
[Runs API](https://learn.microsoft.com/rest/api/azure/devops/pipelines/runs/run-pipeline)
with `templateParameters: {issue, repo_url}` — exactly what `"$ADO" poll` does.
