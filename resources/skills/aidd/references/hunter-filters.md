# Bug hunter filters

The bug hunter can be strict or chatty. Three filters decide **what actually gets filed as
an Azure DevOps work item**, so you don't drown in P3 nitpicks or design opinions. This doc says what
each filter does, its default, how to change it, and which file it lives in.

## Where the filters sit in the pipeline

```
bug-scout        -> candidates (read-only scan)
repro-runner     -> only findings it can PROVE survive
triage-reviewer  -> applies FILTER 2 (defect vs design) and FILTER 3 (cap per run)
ado.py bug       -> applies FILTER 1 (severity floor) + dedup, then files the work item
```

FILTER 1 is code (a script); FILTERS 2 and 3 are prose in an agent prompt you can edit.

---

## FILTER 1 — Severity floor

Drops any finding **less severe** than the floor. Severities run `P0` (worst) to `P3`
(least). Default floor `P2`, so `P3` nitpicks are never filed.

- **Default:** `P2`
- **Change per run (no edit):** set the env var before running —
  `HUNTER_MIN_SEVERITY=P1` (only P0/P1), or `HUNTER_MIN_SEVERITY=P3` (allow everything).
- **Change the default permanently:** edit `DEFAULT_MIN_SEVERITY` in the
  `bug` section of `"$ADO"`.
- **Lives in:** `"$ADO"` (constants `SEV_RANK`, `DEFAULT_MIN_SEVERITY`; the check
  runs just before dedup). Also honours `--min-severity` on the command line.

PowerShell example:
```
$env:HUNTER_MIN_SEVERITY = "P1"
claude -p "/hunt-bugs"
```

---

## FILTER 2 — Defect, not design choice

Files only clear **defects** (the code does something wrong, unsafe, or against its own
documented/tested intent). Subjective design/UX preferences are not bugs. Findings like
"= should repeat the last operation", "operator in the error state is ignored", or
"backspace should work after an operator" are **design choices** and are dropped (or filed
as an `enhancement`, never as a `bug`).

- **Default:** on.
- **Change it:** edit the `FILTER 2` section of `.claude/agents/triage-reviewer.md` — it is
  plain text with examples; loosen or tighten the policy in words. To keep design findings
  as enhancements instead of dropping them, the reviewer sets `BUG_TAG=enhancement` when
  filing.
- **Lives in:** `.claude/agents/triage-reviewer.md` (policy) and `.claude/agents/bug-scout.md`
  (an "out of scope" note so opinions aren't even surfaced upstream).

---

## FILTER 3 — Cap per run

Limits how many work items a single hunt files, keeping the highest-severity ones and preferring
recently-changed code.

- **Default:** `5` per run.
- **Change per run (no edit):** set `HUNTER_MAX_PER_RUN=3` before running.
- **Change the default:** edit the number in the `FILTER 3` section of
  `.claude/agents/triage-reviewer.md`.
- **Lives in:** `.claude/agents/triage-reviewer.md`.

---

## Related knobs

| Env var | Effect | Default |
| --- | --- | --- |
| `HUNTER_MIN_SEVERITY` | Severity floor (FILTER 1) | `P2` |
| `HUNTER_MAX_PER_RUN` | Max issues per hunt (FILTER 3) | `5` |
| `HUNTER_ALWAYS_READY` | File findings as `ai-ready` (auto-fix, autonomous cycle) | off |
| `BUG_TAG` | Tag used on filed work items (`bug`, or `enhancement`) | `bug` |
| `HUNTER_TAG` | Tag marking the hunter as the origin | `ai-hunter` |
| `HUNTER_MODE` | What to file: `bugs`, `improvements`, or `both` | `bugs` |
| `WORK_ITEM_TYPE` | Work item type to create | tries `Bug`, `Issue`, `Task` |

---

## Recipes

Set the env vars for a run, or put them inside a runner (`cycle.ps1`, `hunter-watch.ps1`).

**Strict (only serious, few issues):**
```
$env:HUNTER_MIN_SEVERITY = "P1"; $env:HUNTER_MAX_PER_RUN = "3"; claude -p "/hunt-bugs"
```
**Balanced (the default):** `P2` floor, cap `5` — just `claude -p "/hunt-bugs"`.

**Permissive (surface everything, including nitpicks):**
```
$env:HUNTER_MIN_SEVERITY = "P3"; $env:HUNTER_MAX_PER_RUN = "20"; claude -p "/hunt-bugs"
```
**Autonomous (findings become fixes automatically):**
```
$env:HUNTER_ALWAYS_READY = "1"; claude -p "/hunt-bugs"
```

---

## How to reach and edit the code

Everything lives in the repo folder you already have (wherever you cloned it — nothing in the
repo hardcodes a path). Open it in any editor.

- **Agent behaviour (prose):** `.claude/agents/bug-scout.md`, `.claude/agents/repro-runner.md`,
  `.claude/agents/triage-reviewer.md`. Editing the words changes what they do — no coding.
- **Filing logic + severity floor:** `"$ADO"` (subcommand `bug`).
- **Env knobs:** set them per run in PowerShell (`$env:NAME = "value"` before the command),
  or add the lines inside `.claude/commands/cycle.ps1` / `hunter-watch.ps1` to make them
  permanent for those runners.

Filters take effect on the **next** hunt; work items already filed are unchanged.

See [`SYSTEM.md`](SYSTEM.md) for the whole system and [`POWERSHELL.md`](POWERSHELL.md) for the
runner commands.
