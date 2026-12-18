# PowerShell commands

Central reference for every PowerShell command in this repo. They all live under
`.claude/commands/` and run from the repository root. There are **10** files: **4 you run
directly** (`setup.ps1`, `cycle.ps1`, `hunter-watch.ps1`, `ado-watch.ps1`) and **6 shared
helpers**, which the others load and you never run on their own:

| Helper | What it provides |
| --- | --- |
| `claude-stream.ps1` | The live progress: each tool call and result as it happens. |
| `session-select.ps1` | The **first** menu: is this session about issues, or about repos? |
| `issue-select.ps1` | The board list and the pick of one or more items, with a way back (backed by `scripts/ado list`). |
| `project-select.ps1` | The project menu, and `LOOP_PROJECTS`. |
| `repo-select.ps1` | The repo menu, and `LOOP_REPOS`. |
| `menu-common.ps1` | What `b` (go back) means, shared by every menu. |
| `mode-select.ps1` | The run modes (which steps a pass runs). |
| `model-select.ps1` | The model profiles, and the agent-file retune they imply. |

Every runner shows live progress in the terminal (session start, each tool call, results,
final summary) via `claude-stream.ps1`.

## Prerequisites (once)

- **PowerShell.** Windows PowerShell 5.1 (built in) or PowerShell 7. On macOS, PowerShell 7:
  `brew install powershell`.
- **`claude`** logged in (`claude login`, or `ANTHROPIC_API_KEY` in the environment).
- **Python 3** on the PATH. The name differs per platform — macOS has `python3`, Windows has
  `python` and `py` — and the repo resolves it for you (`scripts/py`,
  `.claude/commands/python-resolve.ps1`), so *any* of the three is enough. Set `PYTHON_CMD` if
  yours lives somewhere unusual (a venv, pyenv, a full path).
- **`git`** on the PATH (the loop clones and pushes to the target repos).
- **`ADO_PAT`, `ADO_ORG`, `ADO_PROJECTS`** in the project's `.env` — run **`setup.ps1`** and it
  asks for the three and writes them. The runners load `.env` on their own.
- Run the commands **from the repository root** (wherever you cloned it). Nothing in the repo
  hardcodes a path: the runners locate the root from their own file.

No `gh` and no other tracker key needed: the flow is 100% Azure DevOps via `scripts/ado.py`.

### Windows or macOS: how to launch

Every command in this file is written in the **Windows** form. On macOS, the script and its
flags are identical — only the launcher changes:

| | Launch |
| --- | --- |
| Windows | `powershell -ExecutionPolicy Bypass -File .\.claude\commands\<script>.ps1` |
| macOS | `pwsh -File ./.claude/commands/<script>.ps1` |

(`-ExecutionPolicy` is a Windows-only concept; macOS needs no equivalent.) The Azure DevOps CLI
is launched the same way on both: **`scripts/ado <subcommand>`**, never `python scripts/ado.py`
— that spelling works on Windows and fails on macOS.

## Which one do I want?

- First time on this machine, or the PAT expired → `setup.ps1`
- **Specific work items done now** → `cycle.ps1`, then "Pick issue(s)" (or `cycle.ps1 -Issue 42,ADO-43`)
- Full autonomous loop, your only job is voting on PRs → `cycle.ps1`, then "Pick a repo"
- The loop on specific repos, no questions → `cycle.ps1 -Repo <name>,<name>`
- The same, plus an AI review comment to read before voting → `cycle.ps1 -LocalValidate`
- Test the loop once → `cycle.ps1 -Once`
- Just hunt bugs across every repo → `hunter-watch.ps1`
- Just fix ready items, no hunting → `ado-watch.ps1` (or `cycle.ps1 -SkipHunt`)

---

## 0. `setup.ps1` — connect this machine to Azure DevOps

> Step-by-step guide, with the PAT scopes and a troubleshooting table: **[`SETUP.md`](SETUP.md)**.

The first command to run on a new machine, and the one to rerun when the PAT expires. It asks
for the three variables the loop cannot start without, **in this order**, and writes them to
the project's `.env`:

```
powershell -ExecutionPolicy Bypass -File .\.claude\commands\setup.ps1
```

| Prompt | Variable | Notes |
| --- | --- | --- |
| 1/3 | `ADO_PAT` | Typing is hidden. `Enter` or `K` keeps the value already in `.env`. |
| 2/3 | `ADO_ORG` | The organization. You can paste the whole URL — the name is extracted. |
| 3/3 | `ADO_PROJECTS` | Every project the loop may act in, picked from a list of the organization's. The first pick is also written as `ADO_PROJECT`, the primary. |

Every question prints the current value and takes **`Enter`** or **`K`** for *keep it* — moving
the loop to another project is `K`, `K`, the new name, and the PAT is never pasted again until
it expires.

Then a **review table** shows, for each variable, the current value, the new one and what is
about to change (`NEW` / `REPLACED` / `unchanged`) — nothing is written before you answer:

```
   Variable      Current                      New value                    Change
   ------------------------------------------------------------------------------------
   ADO_PAT       ************a1b2             ************9xz4             REPLACED
   ADO_ORG       finperiti-ai                 finperiti-ai                 unchanged
   ADO_PROJECTS  (empty)                      Experiments;AI               NEW
   ADO_PROJECT   (empty)                      Experiments                  NEW
   ------------------------------------------------------------------------------------

   [S] save and configure   [E] enter the values again   [P] show the PAT   [C] cancel
```

| Flag | What it does |
| --- | --- |
| `-ShowPat` | The table prints the PAT instead of masking it (`[P]` toggles it during the review). |
| `-NoTest` | Skips the connection test at the end. |

On save it copies the old file to `.env.bak`, replaces the three lines **in place** (every
other variable and comment in `.env` survives), exports them into the current shell and calls
`scripts/ado repos --all --with-queue` — so you find out right there whether the PAT actually
authenticates and has the scopes, instead of on the first loop pass.

Two things it warns about, both of which look like "the setup didn't work":

- **A leftover Windows environment variable.** `ado.py` reads the real environment *before*
  `.env`, so an `ADO_PAT` set at the User/Machine level wins in every new terminal. The
  script detects it and says so.
- **A PAT that authenticates but is missing a scope.** The test fails with the API's message;
  `.env.bak` still holds the previous file.

---

## 1. `cycle.ps1` — self-feeding cycle (gate → triage → fix → hunt)

### Going back

Every menu below offers **`b`** — it returns to the previous one, and a second `b` keeps
walking backwards. Nothing is claimed, no tag moves and no policy is written until the first
pass starts, so a wrong turn anywhere in the chain costs nothing. A menu you already answered
from the command line (`-Project`, `-Repo`, `-Mode`, …) is not asked and `b` skips over it;
at the first menu that *was* asked, `b` says there is nothing behind it.

### The project menu: which projects?

Asked first, because it decides what every menu after it can show. Skipped when `.env`
declares a single project:

```
  Which project(s) should this session work on?

   #   project                      repos   ai-ready
   1   Experiments                  7       3
   2   Infrastructure               5       0
   3   AI                           4       1
   a   all projects (the 3 above)

   The session's repo and issue menus only show what these projects hold.
   Examples: 2   |   1,3   |   1-3   |   a
```

The answer becomes `LOOP_PROJECTS`, which every `ado.py` call honours — the queue, the repo
list, the PR triage and the hunter all stop at that boundary. `-Project Experiments,AI` (or
`-AllProjects`) skips the menu.

### The second menu: what are you working on?

Everything after it depends on this answer:

```
  What do you want to work on?

   #   choice          what happens next        when to use it
   1   Pick issue(s)   each item -> one pass    you already know what you want done; pick one or several, skips the repo/mode/loop menus
   2   Pick a repo     repos -> mode -> loops   the usual session: the queue picks the items, you set the length

   Type a number (1-2), then press Enter to confirm.
```

| Choice | Menus you then get | What runs |
| --- | --- | --- |
| **Pick issue(s)** | the board list, then **the model menu only** | `gate + /next-issue <id>`, one pass per selected item, then the session ends |
| **Pick a repo** | repos → run mode → loops → models | everything described in the rest of this section |

Both paths meet at the model menu — the tier question is the same either way.

### The board list (only on the "Pick issue(s)" path)

```
  Which issue(s) should this session work on?

   #   item     type   state        queue      repo               title
   1   ADO-16   Bug    New          ai-ready   qrcodegenerator    H2 console enabled with no profile gating - unauthentica.
   2   ADO-23   Bug    New          -          auth               CD pipeline never pushes the web container image to ACR.
   3   ADO-24   Bug    Doing        working    auth               Auth login rate-limit is a single global bucket, not pe.
   b   back to the previous menu (nothing is claimed yet)

   Type your choice, then press Enter to confirm. There are 3 items.
   Examples: 2   |   1,3,4   |   2-5   |   ADO-42   |   1,ADO-42   |   b
   Several items = one pass each, worked in the order you type them.
```

It lists **every open work item**, not just the `ai-ready` queue — that is the point of the
menu, since the item you want worked *now* is usually one nobody tagged yet. The `queue`
column says what the loop thinks of each row:

| `queue` | Meaning | Can you pick it? |
| --- | --- | --- |
| `ai-ready` | the loop would have taken this one on its own | yes |
| `-` | open, but not in the queue | yes — this is the normal reason to use this menu |
| `working` | another session claimed it (`ai-working`) | yes, with a warning printed |
| `in review` | its PR is waiting for a vote | yes, with a warning — you would open a second PR |
| `NO REPO` | resolves to no Azure Repo | **no** — refused, and it says why, then asks again |

**You may pick one item or several.** Line numbers, ranges and work item ids can be mixed
(`1,3,4`, `2-5`, `ADO-42`, `1,ADO-42`); a bare number is always the **line** number, so an id
must be written `ADO-42` or `#42`. The same item named twice is one pass, not two, and the
**order you type is the order they are worked** — which is how you sequence items that depend
on each other. A single `NO REPO` row refuses the whole selection rather than being silently
dropped from it, and **`b` goes back** to the session menu.

Choosing the items settles the questions the other menus would have asked: the **repos** come
from the items (`LOOP_REPOS` is the union of what they name), the **mode** is gate +
`/next-issue <id>`, and the **pass count** is the number of items you picked — one pass each.
Opening this menu is free: it is backed by `scripts/ado list`, which claims nothing and moves no
tag, and each item is only claimed by the `/next-issue` of its own pass.

Two selected items in the same repo get a warning, because each pass clones that repo again
from its default branch: the second one won't see the first one's change until you have voted
its PR through.

Skip the menu with `-Issue 42` (or `-Issue ADO-42`, `-Issue 42,ADO-43`). That flag cannot be
combined with `-Repo`, `-AllRepos` or `-Mode` — those belong to the other path, and a run that
quietly ignored half of what you typed would be worse than one that refuses to start.

### The repo menu (the "Pick a repo" path)

It asks which repos this session should work on, listing the project's repos with the number
of `ai-ready` items resolving to each:

```
  Which repos should this session work on?

   #   repo                               ai-ready  area path
   1   AI Agents Documentation            0         -
   2   AIagentTask                        3         -
   3   Experiments                        0         Experiments
   4   qrcodegenerator                    1         -

   a   all repos (the 4 above)

   Type your choice, then press Enter to confirm.
   Examples: 2   |   1,3,4   |   2-5   |   a
   Selection:
```

Accepts single numbers, comma/space lists, ranges (`2-5`) and `a` for all. Enter only
*confirms* what you typed — an empty line asks again rather than silently widening the
session to every repo. The answer scopes the **whole session** — every pass, every step:

| Step | What the scope does |
| --- | --- |
| `policy-ensure` | Only the selected repos get the approval policy. |
| `pr-triage` | PRs in unselected repos are not merged, not abandoned, not even listed. |
| `/next-issue` | An `ai-ready` item whose target repo wasn't selected is left untouched and still `ai-ready` (reported as `out_of_scope`). |
| `/hunt-bugs` | One hunt per selected repo, and `scripts/ado bug` refuses a filing against any other repo. |

It works by exporting `LOOP_REPOS`, which `scripts/ado.py` reads on **every** command — so
even the `ado.py` calls the subagents make on their own stay inside the selection.

Skip the menu with `-Repo` (repo name or URL, repeatable) or `-AllRepos`. **A scheduled or
unattended run must pass one of them**, since the menu needs a terminal. A project with a
single repo doesn't get a menu.

### The run-mode menu (right after the repo one)

A pass is four steps, and a run mode is just which of them are switched on. It is asked
before the pass count, because the answer changes what a "pass" even means:

| Mode | Steps per pass | What it means |
| --- | --- | --- |
| **Full cycle** | gate + triage + `/next-issue` + `/hunt-bugs` | the self-feeding one: the hunt refills the queue it just drained |
| **Issues only** | gate + triage + `/next-issue` | drains the `ai-ready` queue and files nothing new. **Stops on its own** the moment no ready item is left, whatever the pass count says |
| **Hunt only** | `/hunt-bugs` | only looks for work; nothing in this session implements it, so the queue only grows |

The gate and the triage are off in *Hunt only* on purpose: a hunt opens no PR, so there is no
vote to act on. Skip the menu with `-Mode full|issues|hunt`.

### The loop menu (third)

Then it asks how many loops of the chosen mode to run:

```
  How many loops of 'Full cycle' should this session run?

   0    no limit - keeps looping until you stop it (Ctrl+C)
   N    N loops on each of the 2 selected repo(s) (one pass covers them all)

   Type a number (0 for no limit), then press Enter to confirm.
   Loops:
```

`0` is the old behaviour: pass after pass until you stop it. Any other number is a hard cap on
the passes. **A pass always covers every selected repo** — step 2 drains the queue of all of
them, step 3 hunts each one — so `2` with two repos selected means two loops on each repo, not
two in total. Enter only confirms a typed number; an empty line asks again, so you cannot
start an unlimited session by accident.

Skip it with `-Loops N` (`-Loops 0` = no limit) or `-Once` (= `-Loops 1`). A run that already
skipped the repo menu with `-Repo`/`-AllRepos` is not asked either: that is the unattended
path, and without `-Loops`/`-Once` it means no limit, exactly as before. On the **issue** path
this menu never appears at all: one item is one pass, and `-Loops`/`-Once` are ignored there
with a warning.

### The model menu (last, and the only one both paths get)

Last it asks which **model profile** the session runs on:

```
  Which models should this session run on?

   #   profile       session   what it means
   1   Balanced      opus      what the repo ships today: Sonnet does the work, Opus judges it
   2   Economy       sonnet    no Opus anywhere; the review gates drop to Sonnet. Cheapest pass
   3   Max           opus      Opus everywhere except the test runner. Most expensive, best diffs
   4   CLI default   -         passes no --model and touches no agent file (pre-menu behaviour)

   Type a number (1-4) or a profile name, then press Enter to confirm.
   Profile:
```

A profile has **two halves**, because a pass burns its tokens in two places:

| Half | How it is applied |
| --- | --- |
| The `claude -p` session | A `--model` flag on the run — the turn that reads `/next-issue` and `/hunt-bugs`. |
| The six subagents | The `model:` line in `.claude/agents/<name>.md`. Frontmatter **overrides** `--model`, so this has to be a file rewrite — a flag alone would leave `coder` and `code-reviewer` exactly where they were, which is where most of the tokens go. |

`model-select.ps1` snapshots the committed tiers to `.claude/.model-profile.bak.json`
(gitignored) *before* the first edit and restores them in a `finally`. If a run is killed
hard, the snapshot survives and the **next** run restores it before applying anything — the
agent files never drift from what is committed. `Balanced` reproduces the committed tiers, so
picking it rewrites nothing.

Skip it with `-ModelProfile balanced|economy|max|cli-default`. A run that already skipped the
first menu from the command line (`-Issue`, `-Repo`, `-AllRepos`) isn't asked and takes
`Balanced`.

### Each pass, in order:

(The **issue** path runs a cut-down version of this: step 0, then step 2 against one of the
items you picked — one pass per item, in the order you picked them. Step 1 is off because it
acts on the votes of *other* PRs in that repo, and step 3 is off because it only files new
work — neither is what "work these items" means.)

0. `scripts/ado policy-ensure` — makes sure a **min-approvers** branch policy covers the target
   branch of every repo. That policy is what turns your vote into the merge trigger.
1. `scripts/ado pr-triage --complete-approved` — acts on the **human votes** from the previous
   pass: approved → merged (which closes the work item), rejected → PR abandoned and the item
   back to `ai-ready` with the rejection recorded on it.
2. `/next-issue` — implements the next `ai-ready` item and opens a PR with auto-complete
   armed.
3. `/hunt-bugs <repo>` — **one session per selected repo**. Each finding is filed against the
   repo it was found in and born `ai-ready` (`HUNTER_ALWAYS_READY=1`), which is what feeds
   step 2 on the next pass.

**Nothing blocks.** The script never waits for you; there is no Enter prompt. The only human
act in the whole cycle is the vote on a PR in Azure Repos:

| Your vote | What happens |
| --- | --- |
| **Approve** | Auto-complete merges the PR (squash, branch deleted) and the merge closes the work item (`transitionWorkItems`). |
| **Reject** | The next pass abandons the PR and returns the item to `ai-ready`; the loop redoes the change, reading your rejection first. The rejected branch is kept. |
| No vote | The PR just sits there. The cycle keeps going on other items. |

| Command | What it does |
| --- | --- |
| `powershell -ExecutionPolicy Bypass -File .\.claude\commands\cycle.ps1` | Asks issue-or-repo first, then the menus that answer implies. |
| `...\cycle.ps1 -Issue 42` | Works ADO-42 and nothing else, one pass. No menu at all (models: `Balanced`). |
| `...\cycle.ps1 -Issue 42,ADO-43` | Works those two items, one pass each, in that order. No menu. |
| `...\cycle.ps1 -Repo qrcodegenerator,AIagentTask` | Those two repos, no menu. Names or URLs; an unknown one is an error. |
| `...\cycle.ps1 -AllRepos` | Every repo, no menu. Use this for scheduled runs. |
| `...\cycle.ps1 -Loops 3` | 3 passes and exit — 3 loops on each selected repo. No loop menu. |
| `...\cycle.ps1 -Loops 0` | No limit, no loop menu. |
| `...\cycle.ps1 -Once` | One pass and exit (same as `-Loops 1`). |
| `...\cycle.ps1 -IdleSeconds 900` | 15 min between passes. |
| `...\cycle.ps1 -WatchedOnly` | The menu only offers the repos mapped in `ado-repo-map.json`. |
| `...\cycle.ps1 -LocalValidate` | Also posts an AI review as a **comment** on the open PRs (`--no-vote`: the vote stays yours). |
| `...\cycle.ps1 -SkipHunt` | Only drains the queue, doesn't look for new work. |
| `...\cycle.ps1 -MinApprovers 2` | Requires 2 approvals to merge. |
| `...\cycle.ps1 -SkipPolicy` | Doesn't touch branch policies — read the warning below. |
| `...\cycle.ps1 -ModelProfile economy` | Runs the whole session on Sonnet/Haiku. No model menu. |

**Flags:** `-Issue <ids>` · `-Repo <names/urls>` · `-AllRepos` · `-Mode full|issues|hunt` ·
`-Loops N` (0 = no limit) · `-Once` · `-IdleSeconds N` · `-WatchedOnly` · `-LocalValidate` ·
`-SkipHunt` · `-MinApprovers N` (default 1) · `-SkipPolicy` · `-ModelProfile <name>`.

`-Issue` is the picked-items path (one or more ids, one pass each); `-Repo`, `-AllRepos` and
`-Mode` are the repo path. Passing both kinds together is refused. `-Loops`/`-Once` don't apply
to `-Issue`: the pass count is the number of items you named.

Step 0 needs **Project and Team (Read, Write)** on the PAT (that is the scope that creates
policies). Without the policy, `scripts/ado pr` refuses to arm auto-complete — so `-SkipPolicy`
never merges anything unreviewed, it just leaves every PR open until you complete it by hand.

The merge is what closes the work item (`completionOptions.transitionWorkItems`) — there is
no magic word in Azure DevOps.

---

## 2. `hunter-watch.ps1` — continuous bug hunting

Sweeps **every** repo in the project (`scripts/ado repos --all`) and runs `/hunt-bugs` on each —
one session per repo, each finding filed against the repo it was found in — then waits and
repeats.

| Command | What it does |
| --- | --- |
| `powershell -ExecutionPolicy Bypass -File .\.claude\commands\hunter-watch.ps1` | Sweeps every repo and repeats every 24 h. |
| `...\hunter-watch.ps1 -Once` | One sweep of every repo, then exit. |
| `...\hunter-watch.ps1 -IntervalHours 6` | Sweeps every 6 h instead of 24. |
| `...\hunter-watch.ps1 -WatchedOnly` | Only the repos mapped in `ado-repo-map.json`. |
| `...\hunter-watch.ps1 -Repo qrcodegenerator` | Only that repo. |

**Flags:** `-Once` · `-IntervalHours N` (default 24) · `-WatchedOnly` · `-Repo <names/urls>` ·
`-ModelProfile <name>` (same profiles as `cycle.ps1`; started from a terminal without it you
get the profile menu, under Task Scheduler it takes `Balanced` silently).

No interactive menu here — this script is built for Task Scheduler. Narrow it with `-Repo`;
the menu lives in `cycle.ps1`.

---

## 3. `ado-watch.ps1` — continuous fixing loop

Keeps polling Azure DevOps (`scripts/ado next --peek`) and running `/next-issue` on the next
`ai-ready` item — fixing only, no hunting.

| Command | What it does |
| --- | --- |
| `powershell -ExecutionPolicy Bypass -File .\.claude\commands\ado-watch.ps1` | Claims and fixes `ai-ready` items, one after another. |
| `...\ado-watch.ps1 -PollSeconds 60` | Waits 60 s between checks when the queue is empty. |
| `...\ado-watch.ps1 -DryRun` | Shows which item it would pick up, without calling Claude. |

**Flags:** `-PollSeconds N` (default 30) · `-MaxStalls N` (default 10) · `-StallBackoff N`
(default 300) · `-DryRun` · `-ModelProfile <name>` (same profiles as `cycle.ps1`; started
from a terminal without it you get the profile menu, under Task Scheduler it takes
`Balanced` silently).

If the same item reappears `-MaxStalls` times in a row (a sign the run couldn't claim it),
the watcher backs off instead of hammering the same item.

---

## 4. `claude-stream.ps1` — shared helper (don't run directly)

Provides `Invoke-ClaudeStreaming`, which the three runners dot-source to show live progress
instead of going silent while the task runs.

---

See [`SYSTEM.md`](SYSTEM.md) for how the whole system fits together (loops, commands,
subagents, scripts, pipelines, first run).
