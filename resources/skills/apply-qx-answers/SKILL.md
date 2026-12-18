---
name: "apply-qx-answers"
description: "Implements the answered Annex IV decisions (docs/annex-iv-decisions-answers.md) in the IQ repo: finds where the work stands, splits the remaining Qx into balanced ranges and runs parallel agents until every Qx is done, then moves the stages to READY in the #5828 tracking doc. Use with /apply-qx-answers (or /apply-qx-answers Qa-Qb for one range)."
---

# /apply-qx-answers — make every Qx behave as its tracker row, in parallel, to the end

Source of truth: `docs/annex-iv-decisions-answers.md` (every open item answered so the Qx follows its tracker row)
and the rule catalog in `Laws/Aifmd/docs/rules/catalog/` (README explains the files and the contract tests).
Never ask what a rule means: the answer file already says it. Everything written in the repo is in English; follow
CLAUDE.md (test formatting, guard lock: never touch protected files) and `.agents/workflow.md` (commit first line ends
with the ticket number; feature branch off main; PR with the work item linked). Commits use the configured git identity
only, with no attribution lines. The Azure DevOps token comes from the `IQ_ADO_PAT_SOFT_DEV` environment variable; never
print it or write it into the repo, logs, commits or PR text.

Two modes:

- `/apply-qx-answers` (no range): **coordinator**. The normal way to run the skill: it finds where things stand, splits
  what is left, runs workers in parallel and keeps going until nothing is left.
- `/apply-qx-answers Qa-Qb`: **worker** for one range (what the coordinator gives each agent; see Parallel runs).

## Coordinator (no range given)

Do not ask anything: decide, state the plan in one short message, and run.

1. **Find the starting point.** `git fetch`, then read on `origin/main` the Progress section and the Per Qx table of
   the answers file (items with `Code + tests` not yet marked done). Exclude work already in flight: remote branches
   `feature/5828-apply-answers-*`, their PRs (Azure DevOps REST), `git worktree list`, and the `Range Qa-Qb:` progress
   lines on those branches. A range whose branch has had no commit for over 2 hours and has no active PR counts as
   abandoned: take it over from its branch head.
2. **Split what is left** into N ranges (default 4; `--agents N` overrides; at most 6, since each worker builds the
   solution and runs the suite). Balance by item count, cut only between Qx, and keep Qx served by the same validator
   file in the same range.
3. **Start the workers** with the Agent tool, `isolation: "worktree"`, in the background, one per range, each with the
   prompt `/apply-qx-answers Qa-Qb`, its item list and the Parallel runs and Loop sections. Stagger their full suite
   runs (worker k starts its first full run after k x 10 minutes) so the machine does not run every suite at once.
4. **Supervise until done.** Keep only each worker's short result (range, items done, PRs, what is left). When a worker
   stops before its range is done (context limit or error), start a new worker for the rest of that range from its
   branch head. When a PR is blocked by a conflict or a red build, fix it (rebase on `origin/main`, keep both sides'
   catalog rows, rerun the Catalog tests) or hand it to a new worker. Never end the run while a range has items left.
5. **Merge pass.** Confirm every PR merged (auto-complete, squash); then, on one final branch and PR, mark the items done
   in the answers file and replace the per-range lines with one overall Progress line.
6. **Tracking doc.** Only the coordinator edits it (see After the merges).
7. **Re-audit phase.** When no `code + tests` item is left, list the Qx whose tracking-doc state is still not READY,
   split them the same way and run workers in re-audit mode: re-audit each Qx against its tracker row and add the
   missing tests and rows with the same Loop. A gap needing a decision the answers file does not cover is not guessed:
   the worker adds it to `docs/annex-iv-decisions-needed.md` (Qx, tracker row, the doubt, a proposed answer) and leaves
   that stage GAPS.
8. **Report once at the end:** PRs merged, stages moved to READY, Qx now Finished, new decisions written to the needed
   file, and anything still blocked (e.g. an Sdk change waiting for a package).

If the coordinator nears its own context limit, it waits for the running workers, records the state in the Progress
lines and stops; running `/apply-qx-answers` again resumes from step 1. Groups inside a range: up to ~20 items or ~15 Qx
(validator family); larger groups are fine for mechanical items (only `saying:` texts or catalog rows).

## Parallel runs (when a range is given)

Several runs may work at the same time, each on its own range (e.g. `/apply-qx-answers Q150-Q237`) in its own git
worktree. When a range is given:

- Work only on items inside the range; never touch a Qx outside it, and stop when the range is done (do not go on to
  the re-audit of other Qx).
- Work in a dedicated worktree and branch named after the range (`feature/5828-apply-answers-qa-qb`). If the current
  folder is the main clone or another run's worktree, create one: `git worktree add ../IQ-qa-qb -b <branch> origin/main`.
- Progress: write it to a line of its own in the Progress section, starting `Range Qa-Qb:`; never rewrite another
  range's line or the overall count.
- Shared files (catalog CSVs, `decisions.csv`, Vocabulary files, the answers file): before each push, `git fetch` and
  rebase on `origin/main`; resolve conflicts by keeping both sides' rows (the CSVs are row-per-case, so keep every row,
  then sort as the file was sorted) and rerun the Catalog contract tests after any conflict.
- New shared Requirements go in a new Law-local file for the range (e.g. `Vocabulary.Q150_Q237.cs`) instead of
  editing a shared Vocabulary file, to avoid conflicts.
- Tracking doc: a worker started by the coordinator does not edit it; a range run started by hand edits only its
  range's rows (cell edits with the current revision) and adds one Update log line naming the range.
- Do not spawn subagents inside a range run; end with a short result (range, items done, PRs, what is left).

## Loop

For the next group of Qx that still has items with `Work = code + tests`, and for each item:

1. Read the item's tracker row, the requirement, the answer, the validator (`Laws/Aifmd/src/IQ.Laws.Aifmd/Validators/`)
   and the scenario file (`AI/Bdd/`).
2. Test first: write or change the scenario test so it asserts the answered behaviour (outcome and `saying:` text);
   run the class and see it fail for the right reason. Tag it `[Trait("Case", "<case id>")]` and add the rule/case
   rows to the catalog (update `decisions.csv` when a catalog decision changes).
3. Change the validator with the minimum code; run the class green; mutation check (break the new row once, see a
   test go red, restore).
4. If the behaviour lives in the Sdk (`Sdk/src/IQ.ValidationEngine`, e.g. ISIN or CUSIP parsing), implement a
   Law-local condition instead; an Sdk change needs a new Sdk package from the `sdk` pipeline before the Law can use it.
   Record that in the PR.

Then, per group: run the changed test classes, the `Catalog` contract tests and `dotnet format --verify-no-changes` on
the changed files; commit (`Apply the tracker answers for Qa-Qb #5828`, configured git identity, no attribution lines);
push; open a PR to main with work item 5828 linked and auto-complete (squash); update the `Progress` line; move on.
Run the full AIFMD suite every ~3 groups and once at the end of the run (not after every group); if it goes red, fix
it on the newest branch before opening another PR.

After the merges (one pass at the end of the run, or every few groups): mark the items done in the answers file, set
those groups' stages to READY (Status Finished when all three stages are READY or N/A, Audited on = today) in the Final
state per Qx table of the tracking doc https://claude.ai/artifact/J72zPviB5hfTiFJPkaQK3m, and add one Update log line
per run (listing the ranges covered). A stage stays GAPS when the re-audit of its tracker row still finds a missing
test; fix it in the same loop.

A worker stops when its range is done or its context is close to the limit (then commit, push, update its Progress
line, and stop cleanly). Only the coordinator moves on to the re-audit phase and writes the final report.