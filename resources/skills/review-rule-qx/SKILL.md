---
name: "review-rule-qx"
description: "Loops over the Qx not yet READY in the #5828 tracking doc: asks only for the rules spreadsheet path, then audits, fixes (TDD, review), tests, commits and pushes each improved Q(ID) and updates the doc. Use with /review-rule-qx."
---

# /review-rule-qx — Audit Q(ID) rule coverage and fix every confirmed gap on the spot

This run does what `/audit-rule-qx` does — checks, Q(ID) by Q(ID), whether the tests cover
every part of every rule in the Enhanced / Cross-check / Comparison columns — and adds one
thing: **as soon as a group's gaps are confirmed, you implement the fix for them before
moving to the next group**, then re-audit that group so the report shows the state after
the fix, not before.

The audit procedure itself is not copied here. The single source of truth for *how to
audit* is the `audit-rule-qx` skill, so the two can never drift apart on what counts as a
gap. This skill only says what changes.

**Every run is a loop over the tracking doc.** The doc picks the next Qx that is not READY,
the rules spreadsheet says what its rules require, each Qx is committed only when it passes
the improvement gate, and the doc is updated after every Qx. See *Loop mode* below.

**Tracking doc (fixed):** [Acompanhamento review-rule-qx — #5828](https://claude.ai/artifact/J72zPviB5hfTiFJPkaQK3m)
(doc id `J72zPviB5hfTiFJPkaQK3m`). Every run reads and updates this doc; another doc only
when the user names one in the invocation.

**Language:** everything you write — questions, agent instructions, test names, code
comments, commit messages, summaries and the report — is in **English**, whatever language
the user or the spreadsheet uses.

## How to run

1. Load the `audit-rule-qx` skill with the Skill tool, passing along any arguments the user
   gave to `/review-rule-qx`. If it is not available in this session, tell the user in one
   line that this command needs the `audit-rule-qx` skill saved and enabled, and stop. Do
   not improvise the audit from memory: a half-remembered audit produces a report nobody
   can trust.
2. Run **Loop mode** (below), which uses `audit-rule-qx` and every override in this skill.
   Where the two disagree, this skill wins. Wherever `audit-rule-qx` mentions
   `/audit-rule-qx`, treat it as this same run.
3. **One question, then the whole pipeline.** The run asks only for the rules
   spreadsheet's path (L0). Every other choice takes its default and is reported in one
   line, and the run goes on to the end; it stops to ask only for the blockers in L0.

## Override 1 — This run writes code (only to close confirmed gaps)

`audit-rule-qx` is read-only on the code. In this run you **may** edit tests and production
code, commit and push — but only to close gaps that passed the audit's confirmation step
(Step 2.4). Everything else stays as `audit-rule-qx` says:

- never modify the spreadsheet or any file in its folder;
- never weaken, delete or skip an existing passing test to make a gap "go away";
- judge every fix against the spreadsheet text, never against what the production code
  currently does.

The reason the audit was read-only — a reviewer allowed to fix tends to report what it
fixed rather than what was missing — is handled here by keeping the roles apart: the audit
REVIEWER and VERIFIER stay read-only, a separate PROGRAMMER makes the fix, a separate FIX
REVIEWER approves it, and every gap's **initial verdict is recorded before any fix starts**
and is never rewritten.

## Override 2 — Extra preparation (add to `audit-rule-qx` Step 1)

- **Step 1.2:** the `Issue` column links commits. If it is missing, use the issue in the
  tracking doc's title for the whole run (L0).
- **Step 1.5:** besides the test map, record the **command to run one test file**, the
  **command to run the full suite**, the current branch and its remote, and the
  import/fixture/assert style of the existing Qx test files. The working tree must be
  clean and the branch must have no unpushed commits; if not, stop and tell the user
  before touching anything.
- **Step 1.5 notice:** when you report the detected pattern, also say in one line:
  "This run will edit tests/production code and commit one fix per Q(ID), pushing after
  each Q(ID)." It is a notice, not a question: the run continues.
- **Step 1.8:** `audit.json` also records, per requirement, `initial_verdict` and a `fix`
  object (`status`, `commit`, `rounds`, `remaining`), and per group `fix_pushed` (bool).
  Mark `last_group_done` only after the group's fixes are pushed and it has been
  re-audited, so a resume never re-fixes a group nor skips an unpushed one. On resume, if
  local commits exist that are not on the remote, run that group's full suite and push
  them first.

## Override 3 — Fix step, inserted between `audit-rule-qx` Step 2.4 and Step 2.5

After the VERIFIER has confirmed the group's gaps, and **before** deriving statuses, run
this for the group.

**What gets fixed.** Every confirmed requirement with verdict `PARTIAL`, `NOT_COVERED` or
`WRONG`, every unit with status `NO TESTS`, and every `test_issues` item. **What does not:**
`AMBIGUOUS` requirements (they need a decision from the user — they go to *Decisions
needed* with `fix.status = "not attempted: needs decision"`) and `disputed: true`
requirements the VERIFIER could not support with evidence (`fix.status = "not attempted:
disputed"`). Guessing at an ambiguous rule produces a confident-looking test of the wrong
behaviour, which is worse than an open gap.

If the group has nothing to fix, skip straight to Step 2.5.

Otherwise, **one Q(ID) at a time, in spreadsheet order** (all its rule types together, since
they usually share fixtures and production code):

1. **Snapshot.** Copy each affected requirement's verdict into `initial_verdict` in the
   audit file now.
2. **PROGRAMMER** (fresh subagent, may edit files). Give it: the Q(ID)'s rule texts and the
   sibling rules of the group (text only); for each gap its `req_id`, the requirement text,
   `missing`, `suggested_test` and evidence; the related `test_issues`; the test file(s) and
   the production paths the audit identified; the single-file test command; the project's
   test style. It works in TDD on the Q(ID)'s test file, following the existing naming
   pattern (create the per-type file if it does not exist):
   - write the missing test first and run the test file. It must fail **for the right
     reason** — unless the gap was only a missing test and the production code is already
     correct, in which case the test may pass at once; the mutation check below is then
     what proves it is a real test;
   - implement the minimum production code to make it pass, if needed;
   - for `WRONG` caused by a test contradicting the rule: correct that test to assert what
     the spreadsheet says, then fix production code if it goes red; for `WRONG` caused by a
     failing/skipped/xfail test: make it a passing test of the rule (remove the skip/xfail
     only when the rule is now implemented);
   - for a test that asserts nothing or the wrong field/message: make it assert the rule's
     outcome on the rule's field;
   - **mutation check:** for each production branch the requirement depends on (new or
     existing), break it once, run the test file, confirm at least one of the Q(ID)'s tests
     goes red, restore, confirm green. A test that never goes red is not covering the rule.
3. **FIX REVIEWER** (fresh read-only subagent, distinct from the audit REVIEWER/VERIFIER).
   Give it the Q(ID)'s rule texts, the gap list, the `git diff` of the fix and the mutation
   results. It replies ONLY with one of: `APPROVED`; `GAPS:` plus a numbered list (which
   requirement, which concrete test is missing); `BLOCKED: <reason>` (the fix would
   contradict a sibling rule or an existing test that the spreadsheet also supports);
   `NEED: <file or symbol>` (supply it and re-invoke — not a round).
4. **Loop.** On `GAPS`, send the list back to the PROGRAMMER and review again. Limit:
   **3 rounds** per Q(ID). On `BLOCKED`, revert that Q(ID)'s uncommitted changes, set
   `fix.status = "not attempted: blocked"` with the reason, and add it to *Decisions
   needed*. At the round limit, do not stop and do not ask: keep the tests that pass and
   the code that makes them pass, remove any test still red, record the reviewer's last
   gap list verbatim in `fix.remaining`, and commit what exists.
5. **Full suite, then commit — once per Q(ID).** Run the full suite; nothing that passed in
   the baseline may break (if something does, it is part of this Q(ID)'s fix loop, still
   within the round limit). Commit all of the Q(ID)'s changes in one commit, never mixing
   Q(ID)s:
   - all gaps closed: `[ISSUE] Q(ID): close audit gaps — <short summary>`
   - at the limit: `[ISSUE] Q(ID): close audit gaps (open gaps: N) — <short summary>`

   where `[ISSUE]` is exactly the `Issue` value of that Q(ID). Record the hash and rounds in
   each fixed requirement's `fix` object.
6. **Next Q(ID) of the group.** If a later Q(ID)'s fix reveals that an earlier sibling's
   fix commit (same group, not yet pushed) is wrong, use `git commit --fixup=<hash>` and
   `git rebase -i --autosquash` over the group's unpushed commits before the push. Never
   rewrite a pushed commit; never force-push.
7. **Push the group** once every Q(ID) in it has been processed: clean tree, full suite
   once, push, set `fix_pushed = true`.

**Re-audit the group (replaces the result of Step 2.2–2.4 for fixed units).** Re-run the
group's test files and record their outcomes (they replace the baseline outcome for those
files), then run `audit-rule-qx` Steps 2.2 and 2.3 again for the rule units that were
touched, with a fresh REVIEWER. The new verdicts are the **final verdicts**; the
`initial_verdict` stays as recorded. A requirement is `fix.status = "fixed"` only if its
final verdict is `COVERED`; otherwise `"partially fixed"` with what is still missing.

Then continue with `audit-rule-qx` Step 2.5 (deep audit spot-check, if chosen), 2.6
(statuses — derived from the **final** verdicts) and 2.7. The one-line group status becomes
e.g. "Q61 group: 6 units — 3 gaps found, 3 fixed (2 commits, pushed), 5 READY, 1 N/A".

**No parallelism.** Groups are processed strictly one at a time — this run writes to the
tree, so the parallel reviewer calls `audit-rule-qx` allows do not apply.

## Override 4 — Report additions (`audit-rule-qx` Step 3)

Statuses in every sheet are the state **after** the fixes. Add:

- **Summary:** gaps found, gaps fixed, gaps partially fixed, gaps not attempted (needs
  decision / disputed / blocked), number of fix commits and the pushed commit range.
- **Q(ID) overview** and **Rule units:** columns `Gaps found`, `Gaps fixed`, `Fix commit(s)`.
- **Fixes** (new sheet, after *Gaps*): one row per requirement that had a confirmed gap —
  Q(ID), Issue, Rule type, Requirement id, Requirement text, Initial verdict, What was
  missing, Fix status, Fix commit, Rounds, New/changed tests (node ids), Final verdict.
- **Gaps** lists only what is **still** not `COVERED` after the fix, with
  `Initial verdict`, `Fix status` and `Remaining` columns added.
- The Step 3 delivery check also verifies that every confirmed gap appears exactly once in
  *Fixes*, and that every commit hash in the report exists on the remote branch.

The `.md` report adds the *Fixes* table. In the chat, the closing paragraph gives found /
fixed / still-open counts, the pushed commit range, and the Needs-attention list.

## Loop mode — driven by a tracking doc

```
read doc → next Qx → its rules from the spreadsheet → baseline audit → fix → tests → re-audit
  → gate passed: commit, push, update doc   |   gate failed: revert, mark skipped in doc
  → read doc again → next Qx … until no Qx is left to try
```

### L0 — Setup (once per run)

1. **Doc.** Load the docs skill (or the docs `guide`, topic.index) before the first docs
   call, then read the tracking doc (fixed above). Find these tables by their heading text, never by remembered
   ids (ids change between sessions); large tables arrive in parts — page with `next`
   until `complete`:
   - **Final state per Qx** — Qx · Enhanced · Cross-check · Comparison · Status
     (`Finished` / `Needs review` / `No rules in tracker`) · Audited on;
   - **State per Qx** — Qx · Status · Enhanced · Cross-check · Comparison (`before → after`)
     · Commit · Pushed;
   - the **Summary** table and the **Update log** (Time · Event, newest first).
   If one is missing, show the user what the doc has and ask which table holds the state;
   the doc's own structure is the one to keep.
2. **Spreadsheet and repo.** Run `audit-rule-qx` Steps 0 and 1 with the overrides above,
   adjusted as follows:
   - **The one question** (replaces `audit-rule-qx` Step 0.1–0.2): ask **"What is the
     full path of the rules spreadsheet (Enhanced, Cross-check and Comparison columns)?"**
     — skipped when the invocation already gives a path. Split the answer into
     `document_name` and `document_path`, confirm in one line ("Document: … | Folder: …")
     and continue.
   - **Issue** (1.2): with no `Issue` column, use the issue in the doc's title (e.g.
     `#5828`) for the whole run, even when it is closed; say which in the confirmation
     line and in the doc's update log.
   - **Repeated Q(ID) rows** (1.3): one Q(ID) may sit on several rows — e.g. Q58–Q61 once
     per Q57 AIF-type block (HFND, PEQF, REST, FOFS, OTHR). Each row is its own set of
     rule units, keyed `<QID>[<block>]` (block from the row's text; else the row number),
     and every one of them belongs to that Q(ID)'s group.
   - **Order:** the spreadsheet is not always in numeric order (e.g. Q302 sits between
     Q145 and Q146). In loop mode the doc's row order decides what comes next.
   - **Splitting** (1.4) may happen per Q(ID) when the loop reaches it. Store it in the
     rules file and keep it for the rest of the run, so the baseline and the re-audit judge
     the same requirements. A rules file from an earlier version of the spreadsheet: reuse
     the split of every cell whose text is identical.
   - **Branch** (1.5): commits go on a feature branch that is not merged yet. On resume,
     use the branch in the audit file's `loop` object. Otherwise, when the current branch is
     the default branch or already merged into it, fetch and create
     `review-rule-qx-loop-<YYYYMMDD>` from the up-to-date default branch; any other branch
     is kept. Report the branch in one line.
   - **Decisions register:** find the repo's decision files (e.g.
     `docs/annex-iv-decisions-needed.md`, the "Already decided" list in
     `docs/project-overview.md`) and give each Q(ID)'s entries to the REVIEWER, VERIFIER
     and PROGRAMMER. A decided question is judged against its decision; only an open one
     is `AMBIGUOUS`.
   - Loop mode is a standard audit: skip the deep-audit question (fixed requirements still
     get Override 3's mutation check).
   - **Defaults, reported instead of asked:** an in-progress audit file of the same
     spreadsheet is resumed (Step 0.3; a new one is started only when none exists); the
     sheet and columns detected (1.2) and the test pattern (1.5) are shown and used.
   - **Blockers — the only other reasons to stop and ask:** the spreadsheet is not found or
     its Q(ID) / rule columns cannot be identified; the working tree is not clean; the
     suite cannot run (Step 1.6); the docs tools cannot read or edit the tracking doc.
3. **Loop state.** In the audit file, a `loop` object replaces `last_group_done`: doc link,
   doc `rev` bookmark, issue, branch, and per Q(ID) `attempts`, `outcome`,
   `skip_reason`. On resume, push any unpushed commit first
   (Override 2) and make sure the doc shows it (L6) before picking the next Qx.

### L1 — Pick the next Qx

Re-read the doc first (`sinceRev` = the bookmark): the user may have edited it, and their
edits win. Candidates, in the **Final state per Qx** row order:

- every row whose Status is `Needs review`;
- every `No rules in tracker` row that now has rules in the spreadsheet;
- every Q(ID) in the spreadsheet that the doc lacks (add its rows to both tables in L6);
- last, a `Finished` row whose spreadsheet text differs from the rules file it was audited
  against — log it as "spec changed".

The next Qx is the first candidate not on the run's **skip list**. A Q(ID) joins the skip
list when its last attempt failed the gate (L4), when every remaining gap needs a decision,
is disputed or is blocked, or after 3 attempts in this run. A Q(ID) that passed the gate
but still has fixable gaps stays first in line, so it is retried at once from its improved
state. A skipped Q(ID) is a candidate again once the decisions register answers one of
its open questions. No candidate left → L7.

### L2 — Rules and baseline

1. Take the Q(ID)'s rule units — all its rows, all three types — verbatim from the rules
   file, plus the text of every Q(ID) its Cross-check or Comparison rules reference. The
   `.xlsx` stays closed.
2. **Baseline audit:** run the group's test files first (earlier commits may have changed
   them; these outcomes replace the start-of-run baseline for those files), then
   `audit-rule-qx` Steps 2.1–2.4 and 2.6 for this group, with a fresh REVIEWER and
   VERIFIER. Record each requirement's verdict as `initial_verdict` and the unit statuses
   as the baseline. Measure it fresh rather than copying the doc: the doc's
   state came from an earlier spreadsheet and other reviewers, and only a before and an
   after measured the same way on the same text show whether this fix helped.
3. Nothing to fix — baseline `READY` on every unit, or every gap needs a decision, is
   disputed or is blocked → L6 with no commit (the second case joins the skip list), then
   L1.

### L3 — Fix and test

Run Override 3 steps 1–5 for this Q(ID) — PROGRAMMER in TDD, mutation check, FIX REVIEWER,
at most 3 rounds, its test files, then the full suite — and hold the commit for the gate.
Then re-audit the touched units with a fresh REVIEWER (and the VERIFIER for every
non-`COVERED` verdict): these are the final verdicts and statuses.

### L4 — Improvement gate

Score each requirement COVERED 3 · PARTIAL 2 · NOT_COVERED 1 · WRONG 0 (AMBIGUOUS is not
scored); rank each unit READY 0 · NEEDS DECISION 1 · GAPS 2 · NO TESTS 3 · WRONG 4. The
attempt **passes the gate** only when all three hold:

1. the Q(ID)'s test files and the full suite are green — every test that passed in the
   baseline still passes;
2. no requirement's score fell and no unit's rank rose;
3. something moved toward READY: a requirement's score rose, a unit's rank fell, or the
   open `test_issues` went down.

A fall under (2) that the diff did not cause — the VERIFIER finds the fix touched neither
the cited tests nor the code they exercise, so the re-audit simply read the rule more
strictly — counts as a newly found gap, stays open in the doc, and the gate is judged on
the rest.

### L5 — Commit and push, or revert

- **Gate passed:** commit per Override 3 step 5 (one commit, this Q(ID) only,
  `[ISSUE] Q(ID): …`), push it at once with a plain `git push`, confirm the hash is on the
  remote and set `fix_pushed = true`. Then L6.
- **Gate failed:** commit nothing. Restore the tree to `HEAD` — revert the edits and remove
  the untracked files this attempt created — and confirm `git status` is clean. Add the
  Q(ID) to the skip list with the reason ("no requirement moved", "regression in
  Q61.cross_check.R3: …", "suite red after 3 rounds"). Then L6.

### L6 — Update the doc

Write to the doc only after the push or the revert, so every hash it shows is on the
remote. Edit cells in place: find the row by its Qx cell and `replace` each cell with
`ifRev` from your last read; every other row and every user edit stays as it is. These are
status updates: save them as edits, not suggestions.

When nothing was fixed (baseline already READY, or the gate failed), the final statuses are
the baseline ones.

- **Final state per Qx** row: the three final unit statuses (a Q(ID) on several rows shows
  the most severe status per type), Status `Finished` when every type is `READY` or `N/A`,
  else `Needs review`, and Audited on = today (dd/mm).
- **State per Qx** row: Status `Finished` or `Processed (open items)`; each type
  `<baseline> → <final>`, or one word when they are equal; the new hash appended to Commit
  after the earlier ones; Pushed `yes`. Gate failed: Commit and Pushed stay as they were.
- **Update log:** one new row at the top —
  `YYYY-MM-DD HH:MM | Qx: Enhanced A → B, Cross-check C → D, Comparison E → F; commit
  <hash> pushed; N gaps fixed, M open (K need a decision)` — or
  `Qx: attempt N failed the gate (<reason>); nothing committed`.
- **Summary** table: last Qx processed, branch, local HEAD / origin, commits not yet pushed
  (0), and Status `LOOP IN PROGRESS — <finished> of <total> Qx finished`. Refresh the count
  sentence under *Final state per Qx* (how many are finished, and which).

Save the audit file and the bookmark (the `rev` of the last ack), then back to L1.

### L7 — End of run

The run ends when L1 finds no candidate, or when the user stops it. The audit file and the
doc are saved after every Qx, so an interruption or a context compaction loses nothing:
after a compaction, re-read the `loop` object and the doc before picking the next Qx; after
an interruption, the next `/review-rule-qx` resumes where this one stopped.

1. Full suite once more; nothing unpushed.
2. Doc: Summary Status `LOOP COMPLETE`, or `PAUSED — resume with /review-rule-qx`;
   refresh the Summary paragraph's counts; add or refresh a **Decisions needed**
   section listing every requirement this run left `AMBIGUOUS`, disputed or blocked — Qx,
   requirement id, the open question, the options.
3. Report: Step 3 with Override 4, covering the Q(ID)s processed in this run.
4. Chat: one short paragraph — Qx processed, gate passed, finished, skipped (and why),
   commits pushed — then the decisions list. Pull requests are opened or merged only when
   the user asks.

## General rules (in addition to `audit-rule-qx`)

- One commit per Q(ID), only after its fix loop ended with a green full suite; never a red
  test, never two Q(ID)s in one commit. Push once per group.
- The tree is clean and nothing is unpushed before each group starts.
- Audit REVIEWER, VERIFIER, PROGRAMMER and FIX REVIEWER are four distinct subagents; only
  the PROGRAMMER edits files.
- Update the audit file after every Q(ID) fix and every group, so the run can resume.
- Loop mode: a Q(ID) is committed only after passing the gate (L4), pushed at once, and
  only then written to the doc; the skip list and the 3-attempt cap are what end the loop.
- Every commit goes out under the repository's configured git identity, and its message is
  exactly the format above: no co-author, sign-off or tool attribution lines.
- If the session appears unattended, proceed with the most reasonable choice, record the
  assumption in the report's Summary, and continue; leave `AMBIGUOUS` items for the user.