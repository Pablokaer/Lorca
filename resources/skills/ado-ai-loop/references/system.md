# AiAgent — how the system works

This repository is **only the brain** (`AiAgent`). It holds no product code: it carries work
items from **Azure DevOps** through to Pull Requests in **other** Azure Repos repositories,
and it also **discovers** bugs in those same repositories and creates the work items itself.

Two loops that complete each other:

| Loop | In | Out |
| --- | --- | --- |
| **Orchestrator** (fixes) | work item with the `ai-ready` tag | PR in Azure Repos, linked to the item |
| **Bug hunter** (discovers) | a watched repository | bug work items in ADO |

The hunter feeds the orchestrator: it finds the bug, proves it, and creates the item; the
orchestrator picks the item up and fixes it. The only recurring human input is
**prioritizing items** (and, by default, deciding which discovered bugs become automatic
fixes).

```
                 ┌──────────── Azure DevOps (Boards) ─────────────┐
   bug hunter ──►│  creates bug work items (tag: bug [, ai-ready])│
                 │  humans create/prioritize items (tag: ai-ready)│
                 └───────────────────────┬────────────────────────┘
                                         ▼
                            orchestrator (fixing loop)
                        coder → test-runner → code-reviewer
                                         ▼
                    PR in Azure Repos with the work item linked
                                         ▼
              PR opened → ado.py finish closes the item (Completed)
                    merge → transitionWorkItems (already there)
```

---

## How the item gets closed (the difference that trips people up most)

On GitHub, `Fixes AID-1` in the PR body closes the issue. **In Azure DevOps that does not
exist**, and the loop doesn't rely on the merge either: the item is closed explicitly by
`"$ADO" finish`, right after the PR is opened. That is the loop's own definition of done — the
change is written, tested, reviewed and delivered; the `ai-in-review` tag is what says the
human vote is still pending.

`ado.py` handles every end:

- `"$ADO" finish <n> --tag ai-in-review` moves the item to its `Completed`-category state;
- `"$ADO" pr --work-item <n>` creates the PR with the item's `workItemRefs` already set, which
  is also what lets `pr-triage` find the item again;
- `"$ADO" pr-complete` (and `--auto-complete`) completes the PR with `transitionWorkItems`, so
  a repo whose items are *not* closed by the loop still gets the transition;
- `"$ADO" pr-triage` **reopens** the item (back to `New`) when a human rejects the PR — without
  that, a requeued item would stay closed and the queue query would never see it again.

Writing "Fixes ADO-42" in the PR body is human convenience only — it links nothing.

---

## Repository per area path (the source of truth)

The target repo belongs to the **area path**, not to the item. Resolution order:

1. `Target-Repo: <url>` in the work item description (per-item override);
2. `ado-repo-map.json`: `{ "<Area Path>": "<url>" }`, longest prefix wins (whole segments only);
3. Convention: area path `Project\Backend` → `_git/Backend`.

That answers both multi-repo questions at once:

- **Fixing:** every item in an area path inherits that repo (`"$ADO" resolve`).
- **Watching:** the set the hunter sweeps is the one in `ado-repo-map.json` — and, if it is
  empty, every repo in the project (`"$ADO" repos`).

```
"$ADO" resolve ADO-12       # an item's repo
"$ADO" repos                # the watched repos
```

---

## Commands

Commands are instruction files under `.claude/commands/`. They **don't run on their own** —
someone has to invoke `claude -p "<command>"` (see "How commands are executed").

| Command | What it does |
| --- | --- |
| `/next-issue` | Takes and claims the next `ai-ready` work item and runs the fixing loop in its repo. |
| `/work-issue <id> [repo-url]` | Runs the loop for a specific item (the url is optional and overrides resolution). |
| `/hunt-bugs [repo-url]` | Sweeps a repo, proves each finding and creates deduplicated work items. Without a url, uses the first watched repo. |

They all run **unattended** (no questions). The only legitimate stop is "repository not
resolved".

---

## Subagents

Each loop is a chain of specialized subagents (`.claude/agents/`).

**Fixing loop:**

| Subagent | Model | Role |
| --- | --- | --- |
| `coder` | sonnet | Detects the stack and implements the item with the smallest diff possible. |
| `test-runner` | sonnet | Runs the stack's tests/checks; answers `TESTS GREEN` or reports the failure. |
| `code-reviewer` | opus | Strict review of the diff against the acceptance criteria; proceeds only on `APPROVED`. Read-only. |

**Hunting loop:**

| Subagent | Model | Role |
| --- | --- | --- |
| `bug-scout` | sonnet | Read-only. Sweeps the repo (tests, linter, `git log`, risk patterns) and emits **candidates** — never conclusions. |
| `repro-runner` | sonnet | The anti-false-positive gate: a candidate survives only if it is **proven** with a failing test or a concrete repro. |
| `triage-reviewer` | opus | Confirms, dedupes by fingerprint, sets severity and **creates one work item** per finding. Read-only on code. |

The hunter's principle: **prove before reporting**. A finding without a repro is discarded,
so the board is never flooded.

---

## How discovered bugs become fixes (and the human control)

By default the hunter creates the item with the **`bug`** tag (plus `ai-hunter`, marking the
origin), **without** `ai-ready`. The finding waits for human triage and the fixing loop does
**not** act on its own. A human reviews and adds `ai-ready` when they want the fix.

`triage-reviewer` only adds `ai-ready` on its own for a P0/P1 with an obvious, low-risk fix
(by passing `--ready` to `"$ADO" bug`). That's how you regulate how autonomous the system
is, repo by repo.

---

## Tuning the bug hunter (filters)

Three filters control what the hunter creates. Full reference:
[`HUNTER-FILTERS.md`](HUNTER-FILTERS.md).

| Filter | Default | Change via | Where |
| --- | --- | --- | --- |
| **1. Severity floor** | `P2` (P3 discarded) | env `HUNTER_MIN_SEVERITY=P1` (or `P3` for everything), or edit `DEFAULT_MIN_SEVERITY` | `"$ADO"` |
| **2. Defect vs design** | on | edit the `FILTER 2` policy (it has examples) | `.claude/agents/triage-reviewer.md` (+ `bug-scout.md`) |
| **3. Per-run cap** | `5`, most severe first | env `HUNTER_MAX_PER_RUN=3`, or edit the number in the prompt | `.claude/agents/triage-reviewer.md` |

Related knobs: `HUNTER_ALWAYS_READY=1` creates findings as `ai-ready` right away
(autonomy); `BUG_TAG=enhancement` creates them as improvements instead of bugs;
`WORK_ITEM_TYPE` forces the work item type (default: tries `Bug`, `Issue`, `Task`).

Agent behavior is plain Markdown under `.claude/agents/` — edit the prose to change what
they do. The creation logic and the severity floor live in `"$ADO"` (`bug`
subcommand).

---

## Running the self-feeding cycle

To run everything as a single loop — gate, triage, fix, hunt, repeat — use
`.claude/commands/cycle.ps1`.

It opens by asking **what you want to work on**, because the rest of the menus depend on the
answer:

- **Pick issue(s)** — a list of every open work item on the board (`"$ADO" list`, which
  claims nothing), with a `queue` column saying which of them the loop would have taken on
  its own. You choose **one or several** (`1,3,4`, `2-5`, `ADO-42`, or a mix); their own repos
  become the session scope, and the repo, run-mode and pass-count menus have nothing left to
  ask. Each selected item gets **one pass** — gate, then `/next-issue <id>` — in the order you
  picked them, and then the session ends. An item that resolves to no repo is refused up
  front, and `b` goes back to the previous menu (nothing has been claimed yet).
  `-Issue 42` (or `-Issue 42,ADO-43`) skips the list.
- **Pick a repo** — the session described below. `-Repo`/`-AllRepos`/`-Mode` imply it.

Before all of that comes the **project menu**: which of the configured projects
(`ADO_PROJECTS`) this session acts in, with the repo and `ai-ready` counts of each. It is
skipped when only one is configured. What you pick is exported as `LOOP_PROJECTS` and bounds
everything after it — the board list, the repo menu, the queue, the PR triage and the hunter.
`-Project <names>` or `-AllProjects` skip it. Every menu in the chain also takes **`b`** to
step back to the previous one; nothing is claimed until the first pass, so it always costs
nothing.

On the repo path comes the **repo menu**: the selected projects' repos, numbered, with the
count of
`ai-ready` items resolving to each. What you pick scopes the entire session — it is exported as
`LOOP_REPOS`, and `"$ADO"` honours that on every command, so the queue
(`next`/`poll`), the PR triage and the hunter's filings can only touch the selected repos
(an `"$ADO" bug` aimed elsewhere exits with an error). `-Repo <names/urls>` or `-AllRepos`
skip the menu; a scheduled run must pass one of them.

Right after it comes a **run-mode menu** (which steps a pass runs: the full cycle, issues
only, or hunt only) and then a **loop menu**: how many passes to run, `0` meaning no limit. A
pass always covers every selected repo, so `2` with two repos selected is two loops on each of
them. `-Mode`, and `-Loops N` or `-Once`, skip those menus, and so does a run that already
skipped the repo one — unattended runs keep the old no-limit behaviour.

Last comes a **model menu**, the one menu both paths get: which profile the session runs on (`Balanced`, the committed
tiers · `Economy`, no Opus anywhere · `Max`, Opus almost everywhere · `CLI default`, nothing
pinned). A profile sets the `claude -p` `--model` **and** the `model:` line of each subagent
in `.claude/agents/` — frontmatter overrides `--model`, so a flag alone would leave `coder`
and `code-reviewer` untouched, which is where most tokens go. The committed tiers are
snapshotted before the rewrite and restored when the session ends (and, after a hard kill,
by the next run). `-ModelProfile <name>` skips the menu; so does an unattended run, which
takes `Balanced`. Then, each pass chains:

0. `"$ADO" policy-ensure` — a **min-approvers** policy on each repo's target branch.
1. `"$ADO" pr-triage --complete-approved` — acts on the human votes (see below).
2. `/next-issue` — fixes the next `ai-ready` item **of the selected repos** and opens a PR
   (auto-complete armed).
3. `/hunt-bugs <repo>` — one session **per selected repo**, so each finding is filed against
   the repo it was found in.

What makes it self-feeding: in this mode the hunter creates every proven finding as
**`ai-ready`** (the runner sets `HUNTER_ALWAYS_READY=1`, which `"$ADO" bug` honors), so the
next `/next-issue` already has work and the cycle restarts on its own.

```
powershell -ExecutionPolicy Bypass -File .\.claude\commands\cycle.ps1   # Windows
pwsh -File ./.claude/commands/cycle.ps1                                 # macOS (pwsh 7)
...\cycle.ps1 -Issue 42             # work ADO-42 and nothing else, one pass, no menu
...\cycle.ps1 -Issue 42,ADO-43      # those two items, one pass each, in that order
...\cycle.ps1 -Repo qrcodegenerator,AIagentTask   # those repos, no menu
...\cycle.ps1 -AllRepos             # every repo, no menu (scheduled runs)
...\cycle.ps1 -Loops 3              # 3 passes = 3 loops on each selected repo
...\cycle.ps1 -Once                 # one pass (same as -Loops 1)
...\cycle.ps1 -IdleSeconds 900      # 15 min between passes
...\cycle.ps1 -LocalValidate        # + an AI review comment on the open PRs (no vote)
...\cycle.ps1 -ModelProfile economy # whole session on Sonnet/Haiku, no model menu
```

**The cycle never blocks.** The single human act is the vote on the PR in Azure Repos:

- **Approve** → auto-complete merges it and the merge closes the work item.
- **Reject** → the next `pr-triage` abandons the PR, comments the rejection on the work item
  and returns it to `ai-ready`; the next attempt reads that comment (it lands in `ISSUE.md`
  under `## Discussion`) and branches as `ado-<n>-<slug>-r2`.
- No vote → the PR waits, the cycle moves on.

Auto-complete is armed **only** where a blocking min-approvers policy covers the target
branch — otherwise "all policies satisfied" is true immediately and ADO would merge
unreviewed code. `"$ADO" pr` performs that check itself and reports
`auto_complete: false` + a note when the gate is missing, so a missing policy degrades to
"PR stays open", never to "merged without review". The policy is created with
`creatorVoteCounts: false`, so the loop's own identity can never satisfy its own gate; for the
same reason `cycle.ps1 -LocalValidate` runs the AI review with `--no-vote`.

---

## Scripts (`scripts/`)

| Script | Purpose |
| --- | --- |
| `ado.py` | **All** contact with Azure DevOps: queue, work items, tags, comments, repos, PRs, votes, merge, bug creation. |
| `validate_pr_ado.py` | Reviews the loop's PR with the local `claude`, posts the review, votes and (optionally) completes it if approved — no secrets in CI. |

`ado.py` subcommands:

| Subcommand | What it does |
| --- | --- |
| `poll` | Finds `ai-ready` items, claims them and triggers the worker pipeline. |
| `next [--peek] [--repo …]` | Selects (and claims) the next item; JSON or `NONE`. Honours the repo scope; an item it fails to claim is skipped, never handed out. |
| `list [--tag …] [--all] [--repo …]` | Lists work items as JSON — **read-only**, claims nothing. Unlike `next` it shows every open item (not just the queue) plus the repo each resolves to and a `blocked` reason when none does: it is what the pick-issues menu displays. |
| `claim <id>` | Claims one item (`ai-ready` → `ai-working`) for the paths that don't go through `next`/`poll`. |
| `fetch <id>` | Writes `ISSUE.md` (used by the pipeline). |
| `resolve <id>` | Resolves the item's Azure Repo. |
| `projects [--all] [--with-queue]` | Lists the projects the loop may act in (`--all`: every project of the organization, which is what setup offers you to choose from). Backs the project menu. |
| `repos [--all] [--with-queue]` | Lists the repos of every project in scope (name, url, project, area path and, with `--with-queue`, how many `ai-ready` items resolve to each — what the repo menu shows). |
| `git-setup` | Configures the git credential for `dev.azure.com` (Basic header with the PAT). |
| `clone-url <repo>` | Authenticated clone URL (contains the PAT — do not echo). |
| `repo-init --repo <r>` | Gives one repo the gate branch shape (`main` + `dev` + `integrations`), seeding the initial commit if it is empty and moving a stale default branch back to `main`. Idempotent; `--check` only reports (exit 1 on drift). |
| `promote --repo <r> --head dev --base integrations` | Opens the promotion PR that moves a train one gate forward (`dev` -> `integrations` -> `main`). Links no work item, never deletes the source branch, merges no-fast-forward, and opens nothing when there is nothing to promote or a promotion PR is already waiting. |
| `repo-audit [--fix]` | The same check across every repo in scope. ADO fires no "repository created" event, so this sweep is the only way a repo made in the portal is ever noticed. |
| `policy-ensure` | Creates/checks the min-approvers policy — the human-approval gate. `--repo` gates one repository; `--project-wide --branch <name>` gates that branch in **every** repository of the project, including the ones created later (ADO fires no "repository created" event, so a per-repo gate always has a window where a fresh repo is unguarded). |
| `pr` | Creates the PR, links the work item, arms auto-complete behind that gate. |
| `pr-list` / `pr-approve` / `pr-comment` / `pr-complete` | PR lifecycle (`pr-list` reports the human votes). |
| `pr-triage` | Acts on the votes: approved → merge, rejected → abandon + item back to `ai-ready`. |
| `comment <id>` | Comments on the work item. |
| `finish <id>` | Drops the queue tags (`ai-working`, `ai-failed` **and** `ai-ready`) and (optionally) moves to the final state. |
| `fail <id>` | Releases the item after a failure (`ai-failed` or `--requeue`). |
| `bug` | Creates the hunter's work item, deduped by fingerprint. |

---

## Pipelines (Azure Pipelines)

| Pipeline | Trigger | What it does |
| --- | --- | --- |
| `azure-pipelines/orchestrator-poll.yml` | **manual trigger only** | Finds `ai-ready` items, claims them and fires a worker for each. |
| `azure-pipelines/repo-audit.yml` | **daily schedule** (06:00 UTC) | Sweeps every repo into the gate branch shape. Deliberately unscoped (`LOOP_REPOS=''`) — it exists to reach the repo nobody selected. Creates branches only: no PR, no work item, no code. |
| `azure-pipelines/orchestrator-work.yml` | triggered (by the poll or manually) | Clones the target, runs the fixing loop, opens the PR, and always releases the work item (success or failure). |

Details that matter:

- **Secrets don't expand in macros.** `$(ADO_PAT)` inside a `script:` is **not** substituted
  for variables marked as secret. Every secret is mapped under `env:` and read as
  `$ADO_PAT`. If you edit the YAMLs, keep the pattern.
- **The item never gets stuck.** The `condition: succeeded()` step runs
  `"$ADO" finish --tag ai-in-review`; the `condition: failed()` step runs
  `"$ADO" fail` with the build link. Without that, a run that breaks leaves the item in
  `ai-working` forever.
- **Claim before dispatching.** The `poll` swaps the tag before creating the run and reverts
  if the dispatch fails — two simultaneous polls won't work the same item.

Azure Pipelines is the only CI in the loop: there are no GitHub Actions workflows.

---

## How commands are executed

A slash command is inert on its own. It runs when someone invokes `claude -p`. Two modes,
and you can use both.

**1. Cloud (no machine to keep awake).** The pipelines run **when you trigger them**. There
is no schedule: those runs consume Claude via `ANTHROPIC_API_KEY`, metered separately from
the subscription the local CLI uses.

**2. Local (to test or to run on your machine).** In a terminal with `claude` logged in:

```
claude -p "/hunt-bugs https://dev.azure.com/<org>/<proj>/_git/<repo>"   # one repo
claude -p "/hunt-bugs"                                                   # 1st watched repo
```

PowerShell runners call `claude` for you:

```
# continuous fixing loop (claims ai-ready items and fixes them)
powershell -ExecutionPolicy Bypass -File .\.claude\commands\ado-watch.ps1

# continuous hunt: sweeps ALL watched repos, waits and repeats
powershell -ExecutionPolicy Bypass -File .\.claude\commands\hunter-watch.ps1 -Once
powershell -ExecutionPolicy Bypass -File .\.claude\commands\hunter-watch.ps1 -IntervalHours 6
```

Both show **live progress** in the terminal via `claude-stream.ps1`.

### Do I need an Anthropic key?

Depends on the layer:

- **The scripts** (`ado.py`, and the API side of `validate_pr_ado.py`) talk only to **Azure
  DevOps** — they need `ADO_PAT`, never an Anthropic key. All the enumeration, dedup and
  item creation is testable that way.
- **The `claude -p` loop** is an LLM run and needs to authenticate with Anthropic:
  - **Local / interactive:** `claude login` with a Pro/Max subscription — no API key.
  - **Container / CI / headless:** there's no browser for OAuth, so `ANTHROPIC_API_KEY` in
    the environment is required. That's how the work pipeline is wired.

---

## PowerShell runners

There are **10** files under `.claude/commands/`: **4 you run directly** (`setup.ps1`,
`cycle.ps1`, `hunter-watch.ps1`, `ado-watch.ps1`) and **8 helpers** (`claude-stream.ps1`,
`menu-common.ps1`, `project-select.ps1`, `session-select.ps1`, `issue-select.ps1`,
`repo-select.ps1`, `mode-select.ps1`, `model-select.ps1`). Command-by-command reference:
**[`POWERSHELL.md`](POWERSHELL.md)**.

- `setup.ps1` — asks for `ADO_PAT`, `ADO_ORG` and the project list, shows a review table and
  writes `.env`, then proves the connection with `"$ADO" repos`. Run it first on a new
  machine, and again when the PAT expires. Guide: [`SETUP.md`](SETUP.md).
- `cycle.ps1` — pick issues (one pass per selected item) or pick repos (gate → PR triage → fix
  → hunt, self-feeding); after the menus it never blocks, and your vote on the PR is the only
  human step.
- `hunter-watch.ps1` — sweeps the repos for bugs, periodically. `-Repo` narrows it; no menu.
- `ado-watch.ps1` — fixes `ai-ready` items continuously (no hunting).
- `menu-common.ps1` — what `b` (go back) means, so every menu spells it the same way.
- `project-select.ps1` — the project menu and the `LOOP_PROJECTS` scope.
- `session-select.ps1` — the second menu: issues, or a repo session.
- `issue-select.ps1` — the board list and the multi-item pick (with a way back), backed by
  `"$ADO" list`.
- `repo-select.ps1` — the repo menu and the `LOOP_REPOS` scope, shared by the runners.
- `mode-select.ps1` — the run-mode menu: which steps a pass runs.
- `model-select.ps1` — the model-profile menu: the session's `--model` plus the subagent
  tiers in `.claude/agents/`, snapshotted and restored around the run.

---

## Validating pull requests (two layers)

Reviews happen twice, independently:

1. **Inside the loop, before the PR exists** — the `code-reviewer` subagent (opus) checks the
   diff against the acceptance criteria (correctness, security, tests, hygiene, conventions)
   and only lets the loop proceed on `APPROVED`.
2. **In Azure Repos, after the PR is open** — a build validation **branch policy** pointing
   at `templates/ado/pr-validate.yml`, which runs Claude over the diff and fails validation
   on `VERDICT: REQUEST_CHANGES`. Configured once per repository (step by step in the
   template's header) and requires `ANTHROPIC_API_KEY` in the project's Library.

**Secret-free option (layer 2, local).** If you'd rather not put a Claude credential in the
Library, run the review locally: `cycle.ps1 -LocalValidate` (or `scripts/validate_pr_ado.py`)
reviews the freshly opened PR with your logged-in `claude` and posts the review as a comment.
The cycle passes `--no-vote`, so the review is advice for you to read before voting — the
approve/reject stays yours, and this identity is the PR's own author anyway. Run the script by
hand without `--no-vote` if you do want it to vote, and with `--complete-if-approved` if you
want it to merge what it approves (that bypasses the human gate on purpose).

Layer 3 is the human vote itself, enforced by the min-approvers branch policy — see "Running
the self-feeding cycle".

---

## Tags and conventions

| Tag | Meaning |
| --- | --- |
| `ai-ready` | Item ready for the fixing loop to pick up. |
| `ai-working` | Item already claimed by a run (not picked up again). |
| `ai-in-review` | The loop finished and opened the PR; the item is already in its done state, awaiting the vote/merge. |
| `ai-failed` | The run failed; the item was released with a comment explaining. |
| `bug` | Hunter finding awaiting human triage (not fixed automatically). |
| `ai-hunter` | Marks that the item was created by the bug hunter. |
| `fp-<hash>` | The finding's fingerprint — what stops the hunter from creating a duplicate. |

- Tags in Azure DevOps don't need to be created beforehand: they come into existence on
  first use.
- **`ai-ready` and `ai-working` are mutually exclusive** — the claim swaps one for the other,
  and every writer goes through `tags_update`, which rewrites `System.Tags` with `replace`
  and then checks the response. A `add` op on `System.Tags` *merges* (ADO answers 200 without
  removing anything), which is how an item once ended up `ai-ready; ai-working` and got
  worked twice; that write is now rejected instead of passing silently. If you ever see both
  tags on one item, `"$ADO" claim <id>` repairs it.
- **The state follows the tag**, so the board column isn't a wall of New items. The name is
  never a constant — it is per-process *and* per-type — so the item's *type* is asked which of
  its states has the category we want:

  | Tag | State category | Here | Override |
  | --- | --- | --- | --- |
  | `ai-working` (claim) | `InProgress` | `In progress` (`Doing` for a Task) | `WORKING_STATE` |
  | `ai-in-review` (`finish`) | `Completed` | `Completed` (`Closed` in Agile) | `DONE_STATE` |
  | back to `ai-ready` (rejection, `fail --requeue`) | `Proposed` | `New` | `READY_STATE` |

  The claim is deliberately best-effort: a state the process refuses is a warning on stderr,
  never a failed claim — the tag is what governs the queue. A finished or cancelled item is
  never moved by a claim, so it can't reopen one. The **reopen** is the strict one: `ready_items`
  filters closed states out of the queue, so an item requeued while still `Completed` would
  carry `ai-ready` and never be picked up. `wi_reopen_state` therefore raises, and `pr-triage`
  reports the item under `failed` instead of pretending it went back to the queue.
- Hunter dedup: besides the `fp-<hash>` tag, the description carries
  `<!-- hunter:fp:<hash> -->` for human reading.
- The item is closed by `"$ADO" finish` as soon as the PR is opened; the **merge of the linked
  PR** transitions it as well (`transitionWorkItems`). Text in the PR body never does.

---

## First run (local, step by step)

1. **Tooling (once):**
   - `claude` logged in (`claude login`, or `ANTHROPIC_API_KEY`).
   - PowerShell (Windows: built in; macOS: `brew install powershell`).
   - Python 3 and `git` on the PATH. Either interpreter name works — macOS ships `python3`,
     Windows ships `python`/`py`, and the repo resolves whichever exists (`PYTHON_CMD`
     overrides it).
   - `cp .env.example .env` and fill in `ADO_PAT`, `ADO_ORG`, `ADO_PROJECT` (plus
     `ADO_PROJECTS` when the loop should cover more than one).
   - Confirm the wiring: `"$ADO" repos` should list your repo(s), and
     `"$ADO" next --peek` should answer something (an item or `NONE`).

2. **Seed the first task.** `/next-issue` needs an `ai-ready` item. If `--peek` prints
   `NONE`, tag a work item with `ai-ready`, or let the hunter seed it:
   `$env:HUNTER_ALWAYS_READY="1"; claude -p "/hunt-bugs"`.

3. **First pass** — validates the whole chain once:

   ```
   powershell -ExecutionPolicy Bypass -File .\.claude\commands\cycle.ps1 -Once   # Windows
   pwsh -File ./.claude/commands/cycle.ps1 -Once                                 # macOS
   ```

   It creates the approval gate, runs `/next-issue` (opens a PR with auto-complete armed) and
   hunts each repo. Nothing waits for you. That proves `claude`, the PAT, the clone and the
   push work end to end. Check that the PR reports `auto_complete: true`; if not, the PAT
   lacks Project and Team (Read, Write) and the policy could not be created.

4. **Vote on the PR** in Azure Repos. Approve merges it and closes the work item; Reject makes
   the next pass abandon it and requeue the item. This is the only manual step there is.

5. **Leave it running** once step 3 runs clean:

   ```
   powershell -ExecutionPolicy Bypass -File .\.claude\commands\cycle.ps1 -IdleSeconds 900
   pwsh -File ./.claude/commands/cycle.ps1 -IdleSeconds 900                      # macOS
   ```

   Add `-LocalValidate` to get an AI review comment on each PR before you vote.

---

## Setup (once)

Full step by step in [`ORCHESTRATOR.md`](ORCHESTRATOR.md). Summary:

| Item | Where |
| --- | --- |
| PAT with Work Items (R/W), Code (R/W), PR Contribute, Build (R/Execute), Project and Team (R/W — creates the approval policy) | Azure DevOps → User settings |
| `ai-loop` variable group (`ADO_PAT`, `ADO_ORG`, `ADO_PROJECT`, optional `ADO_PROJECTS`, `ADO_WORK_PIPELINE_ID`, `ANTHROPIC_API_KEY`) | Pipelines → Library |
| Both pipelines created from `azure-pipelines/*.yml` | Pipelines → New pipeline |
| This repo's own CI (`azure-pipelines/ci.yml`, promotes `dev` → `main`) — needs Contribute for the build identity and no PR policy on `main` | Pipelines → New pipeline |
| `ado-repo-map.json` filled in (or area paths following the convention) | root of this repo |
| Local `.env` | root of this repo (gitignored) |
| PR validation branch policy in the target repo | optional, `templates/ado/pr-validate.yml` |
| CI (build + tests) pipeline in the target repo | optional, `templates/ado/ci.yml` |
