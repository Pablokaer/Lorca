---
name: "audit-rule-qx"
description: "Final read-only audit of Q(ID) rule coverage: asks for the rules spreadsheet (Enhanced / Cross-check / Comparison columns), checks every Qx test against its rules, outputs a filterable gap report. Use with /audit-rule-qx (use /review-rule-qx to also fix the gaps)."
---

# /audit-rule-qx — Final coverage audit of Q(ID) rules

This is the read-only audit. `/review-rule-qx` runs this same audit and, in addition,
fixes every confirmed gap as soon as it is found; it loads this skill and overrides only
the parts it states, so the definition of a gap lives here alone.

This is the companion of `/add-rule-qx`. That skill **implemented** the rules; this one
**audits** the result. Given a spreadsheet where every Q(ID) row carries up to three rules —
one per column: **Enhanced**, **Cross-check** and **Comparison** — you check, Q(ID) by
Q(ID), whether the tests in the repository cover every part of every rule correctly, and
you finish with a report the user can filter: what is fully covered and done, what has
gaps, and exactly which part of each rule is not covered.

**This skill is read-only on the code.** You never edit tests or production code and never
commit them. The output is a diagnosis precise enough that a later `/add-rule-qx` run (or a
person) can close each gap without re-investigating. Keeping audit and fix separate is
deliberate: a reviewer that is also allowed to fix tends to report what it fixed, not what
was missing. (When the user wants the gaps fixed in the same run, that is `/review-rule-qx`,
which keeps the auditing and fixing roles in separate agents.)

**Language:** everything you write — questions, agent instructions, summaries and the
report — is in **English**, whatever language the user or the spreadsheet uses.

## Run variables

Filled on every invocation from the user's answers; never reuse values from a previous run
without asking again.

```
var char document_name = {{document_name}}   # e.g. "AIF2025_rules_final.xlsx"
var char document_path = {{document_path}}   # e.g. "~/Documents/AIFMD/spec"
```

## Step 0 — Initial questions (mandatory, one at a time, on every run)

1. Ask: **"What is the name of the spreadsheet that contains all the rules for each Q(ID)
   (Enhanced, Cross-check and Comparison columns)?"** → `{{document_name}}`.
2. Ask: **"What is the local path (folder on your computer) where this spreadsheet is
   located?"** → `{{document_path}}`.

Do not explore files before both answers are in. Use the ask-user-question tool when
available. Confirm in one line: "Document: … | Folder: …".

3. **Check for an interrupted audit.** If `.audit-rule-qx/<document_name>.audit.json`
   exists in the repository with `status` other than `complete`, show a one-paragraph
   summary (Q(ID)s audited, how many READY / GAPS / other, last Q(ID) done) and ask:
   **"Resume after <Q(ID)>, or start over?"** On *start over*, rename the old file with a
   timestamp suffix. On *resume*, skip to the first group not yet audited.

## Step 1 — Preparation

1. **Locate the spreadsheet** in `{{document_path}}` (a connected folder on the user's
   computer or the open repository). If the folder is not connected, request access. If the
   file is not found, ask for the full path or an attachment. **Never modify the
   spreadsheet or any file in that folder.**

2. **Read the structure.** Row 1 is the header. Identify:
   - the `Q(ID)` column (e.g. `Q61`, `Q61a`);
   - the three rule columns — **Enhanced**, **Cross-check**, **Comparison** (match headers
     case-insensitively and tolerate variants such as `Cross check`, `Crosscheck`,
     `Comparison rule`);
   - the `Issue` column if present, and any other useful column (field, severity, expected
     error message).
   If a column is missing or more than one sheet is a candidate, confirm with the user.
   Show the sheet, the detected columns, the first and last Q(ID), the number of Q(ID) rows
   and the number of non-empty rule cells per column, and get confirmation.

3. **Extract once.** Write `.audit-rule-qx/<document_name>.rules.json`: one entry per
   **rule unit** = one non-empty cell (Q(ID) × rule type), with row number, Q(ID), Issue,
   rule type (`enhanced` / `cross_check` / `comparison`) and the cell text verbatim. An
   empty cell is recorded as `N/A` for that Q(ID) and type — it is not a gap. From here on
   nobody reopens the `.xlsx`; one read means one interpretation of every cell.

4. **Split every rule unit into atomic requirements.** This is what lets the report say
   *which part* of a rule is not covered instead of just "partially covered". For each
   rule unit, list the independent checkable statements it contains — each condition,
   field, threshold or boundary, expected outcome (error/warning/pass and message), each
   exception or exemption, each referenced field of another Q(ID) (typical of
   Cross-check), each compared value or tolerance (typical of Comparison). Give each an id
   `<QID>.<type>.R<n>` (e.g. `Q61a.cross_check.R2`) and keep the wording close to the
   source text. Store them in the rules file. Do this for all units before auditing, so
   every reviewer audits against the same decomposition and the report's numbers are
   comparable across Q(ID)s.

5. **Explore the repository** (repo path, branch, test framework, test folder, the command
   to run one test file, the command to run the full suite, how tests are collected). Find
   the naming pattern per Q(ID) and rule type — e.g. `test_Q61_enhanced.py`,
   `test_Q61_cross_check.py`, `test_Q61_comparison.py`, or one file per Q(ID) with classes
   per type. Build the map `rule unit → test file(s) → test functions`. Also search for
   tests elsewhere that cite the Q(ID) or Issue in their name, docstring or comment.
   Show the user the detected pattern and how many rule units have no test file at all,
   and confirm before auditing.

6. **Baseline run (once).** Run the full suite once and record every test's outcome
   (passed / failed / error / skipped / xfail) in the audit file. Also collect the test list
   (e.g. `pytest --collect-only -q`). A failing, skipped or xfail test **does not count as
   coverage**, however well it is written; the baseline is what makes that rule mechanical
   instead of a judgement call. If the suite cannot run at all, tell the user and ask
   whether to continue with a static-only audit (record that choice in the report header).

7. **Use the `/add-rule-qx` ledger as a hint, not as evidence.** If
   `.add-rule-qx/<document_name>.ledger.json` (or a ledger for an earlier version of the
   spec) exists, load its `open_gaps` and `SKIPPED` notes and pass them to the reviewer as
   "previously reported issues to re-check". The audit re-verifies everything from the
   code; a row marked `OK` in the ledger can still have gaps.

8. **Form groups and initialise the audit file.** Group rule units by Q(ID) base
   (`Q61`, `Q61a`, `Q61b` → one group): siblings share test files and often reference each
   other, so auditing them together catches contradictions and avoids re-reading the same
   files. Ask once whether the user wants a **deep audit** (adds the mutation spot-check in
   Step 2.5; slower) — default to standard for large documents. Create
   `.audit-rule-qx/<document_name>.audit.json` with: `document_name`, `document_path`,
   repo, branch, commit hash audited (`git rev-parse HEAD`), baseline summary, audit mode,
   `status` (`in-progress` / `complete`), `last_group_done`, and one entry per rule unit
   (fields in Step 2). Create a task list with one task per group.

## Step 2 — Audit, one group at a time

For each group, in spreadsheet order:

1. **Assemble the package for the REVIEWER** (a read-only subagent, fresh context):
   - every rule unit of the group: Q(ID), type, verbatim text and its atomic requirements;
   - the full content of the group's test files (here the whole file is needed — the
     question is what *is* there, not what changed);
   - the baseline outcome of each test in those files;
   - previously reported issues from the `/add-rule-qx` ledger, if any;
   - paths to the production code the tests exercise (the reviewer may answer
     `NEED: <file or symbol>`; give exactly that and call it again — not a new round).

2. **Ask the REVIEWER to classify every requirement**, returning **JSON only**, one object
   per requirement:

   ```json
   {
     "req_id": "Q61a.cross_check.R2",
     "verdict": "COVERED | PARTIAL | NOT_COVERED | WRONG | AMBIGUOUS",
     "evidence": ["tests/test_Q61_cross_check.py::test_q61a_rejects_mismatched_nav"],
     "missing": "What exactly is not verified (empty when COVERED)",
     "suggested_test": "Concrete test to add: input, expected outcome (empty when COVERED)",
     "notes": "Optional"
   }
   ```

   plus a list `test_issues` for problems found in tests themselves (asserts nothing or
   only that no exception is raised, asserts a different field/value than the rule, wrong
   expected message, duplicated test, test citing a Q(ID) it does not exercise).

   Verdict meaning — give these to the reviewer verbatim:
   - `COVERED` — at least one **passing** test exercises this requirement and would fail
     if the behaviour were wrong (it asserts the outcome the rule states, on the field the
     rule names, including the boundary when the rule has one).
   - `PARTIAL` — tested, but something is missing: only the positive or only the negative
     case, boundary or null/empty value not tested, outcome checked loosely (e.g. "an
     error" instead of the specific error/message), or only some of the referenced fields.
   - `NOT_COVERED` — no test exercises it.
   - `WRONG` — a test asserts behaviour that contradicts the rule text, or the only tests
     covering it are failing/skipped/xfail in the baseline.
   - `AMBIGUOUS` — the rule text cannot be checked without a decision (unclear, or
     contradicts a sibling rule). State the open question.

   Tell the reviewer: cite evidence by test node id; never call a requirement `COVERED`
   without one; judge against the spreadsheet text, not against what the production code
   happens to do.

3. **Verify the evidence mechanically.** For every cited test: it exists in the collected
   test list and it passed in the baseline. If not, downgrade the requirement to `WRONG`
   (failing/skipped) or `NOT_COVERED` (test does not exist) and note why. This removes the
   most common reviewer error — citing a plausible-looking test name — at zero agent cost.

4. **Confirm the gaps (second opinion).** If the group has any `PARTIAL`, `NOT_COVERED`,
   `WRONG` or `AMBIGUOUS` requirement, invoke a **VERIFIER** subagent (fresh, read-only,
   distinct from the reviewer) once for the group, with the same package plus the
   reviewer's non-`COVERED` verdicts, asking it to confirm or reject each one with
   evidence. Where they disagree, keep the verdict the verifier supports with a test node id
   or a quoted line of the rule; if neither can, keep the more conservative verdict
   (`PARTIAL` over `COVERED`) and flag `disputed: true`. A gap report that cries wolf costs
   the user more time than it saves, so false gaps matter as much as missed ones.

5. **Deep audit only — spot-check `COVERED`.** For each rule unit pick the requirement
   with the most specific evidence, temporarily break the corresponding production branch,
   run only that test file, confirm a cited test goes red, and restore. Never leave the
   tree modified: check `git status` is clean and `HEAD` unchanged after every spot-check.
   A requirement whose cited tests stay green under the mutation becomes `PARTIAL` with
   `missing: "test does not detect the behaviour breaking"`.

6. **Derive statuses** (the report's filters are built on these, so apply them exactly):
   - **Rule unit status:**
     - `READY` — every requirement `COVERED`, no `test_issues` against its tests. Done;
       needs no more adjustment.
     - `GAPS` — at least one requirement `PARTIAL` or `NOT_COVERED`, or a `test_issue`.
     - `WRONG` — at least one requirement `WRONG` (contradicting or failing tests). This
       outranks `GAPS`.
     - `NO TESTS` — no test exercises any requirement of the unit.
     - `NEEDS DECISION` — at least one requirement `AMBIGUOUS` and none `WRONG`.
     - `N/A` — empty cell in the spreadsheet.
   - **Q(ID) status:** `READY` only if every non-`N/A` unit is `READY`; otherwise the
     most severe unit status, in this order: `WRONG` > `NO TESTS` > `GAPS` >
     `NEEDS DECISION`.
   - **Coverage %** per unit = covered requirements / total requirements.

7. **Record and move on.** Write the group's verdicts, evidence, statuses and test issues
   to the audit file, set `last_group_done`, and post one line in the chat
   ("Q61 group: 6 units — 4 READY, 1 GAPS, 1 N/A"). Then the next group.

**Parallelism.** Groups are independent and nothing is written to the code, so in a
standard audit you may run up to 4 reviewer calls for different groups at once (not in a
deep audit — spot-checks touch the tree). Only you (the main agent) write the audit file,
after each call returns, so it never gets interleaved writes.

**Stop condition.** Stop after the group containing the last non-empty Q(ID). If an empty
Q(ID) row appears before it, tell the user and ask whether to continue past it. Set
`status = complete` in the audit file.

## Step 3 — The report

Load the **xlsx skill** before building the workbook. Generate
`.audit-rule-qx/<document_name>.audit-report.xlsx` from the audit file — never from memory
of the conversation — so it is complete and reproducible.

Every data sheet: header row frozen, **AutoFilter on**, column widths set, rule text
wrapped, and the status column colour-coded (READY green, GAPS amber, WRONG red, NO TESTS
dark red, NEEDS DECISION purple, N/A grey). Use real cell values (no images), so filters
and sorting work.

1. **Summary** — document, folder, repo, branch, commit audited, date, baseline result
   (passed/failed/skipped counts), audit mode (standard / deep / static-only); counts of
   Q(ID)s and rule units per status, broken down by rule type (Enhanced / Cross-check /
   Comparison); overall requirement coverage %; and a short **Needs attention** list naming
   every Q(ID) that is not `READY`, or an explicit statement that all are.
2. **Q(ID) overview** — one row per Q(ID): Q(ID), Issue, Enhanced status, Cross-check
   status, Comparison status, overall status, coverage %, number of open gaps. This is the
   one-glance board.
3. **Rule units** — one row per Q(ID) × type: Q(ID), Issue, Rule type, Rule text, Status,
   Requirements (total / covered / partial / not covered / wrong / ambiguous), Coverage %,
   Test file(s), Covering tests, Gap summary. Filter by Status to get "ready" vs "gaps".
4. **Ready (done)** — only `READY` units, with the detail that proves it: for each
   requirement, its id, text and the test node ids that cover it. This is the record of
   what is finished and needs no more work, so it must be traceable requirement by
   requirement, not just a list of Q(ID)s.
5. **Gaps** — one row per requirement that is not `COVERED`: Q(ID), Issue, Rule type,
   Requirement id, **Requirement text (the part of the rule not covered)**, Verdict,
   What is missing, Suggested test, Existing related tests, Disputed (Y/N), Previously
   reported in `/add-rule-qx` (Y/N). This is the sheet someone works from to close gaps.
6. **Test issues** — every `test_issues` item and every failing/skipped/xfail test in the
   audited files: test node id, Q(ID), problem, baseline outcome.
7. **Decisions needed** — every `AMBIGUOUS` requirement with the open question.
8. **Traceability** — every requirement of every unit (all verdicts), for full lookup.

Also write `.audit-rule-qx/<document_name>.audit-report.md` with the Summary, the Q(ID)
overview table and the Gaps table, for reading in the repo or in a PR.

### Delivery

1. Check the workbook opens and every sheet's row count matches the audit file (every
   non-empty rule cell appears exactly once in *Rule units*; every non-`COVERED`
   requirement appears exactly once in *Gaps*). Fix before delivering.
2. Send the `.xlsx` to the user and, if the spreadsheet's folder is connected and writable,
   also save a copy **beside it as a new file** (`<document_name stem>.audit-report.xlsx`,
   never overwriting an existing file). Say where it was saved.
3. In the chat: one short paragraph with the headline numbers and the Needs-attention list.
4. Do not commit anything unless the user asks. If they do, commit only the
   `.audit-rule-qx/` files with `audit-rule-qx: coverage audit for <document_name>`.

## General rules

- Never modify the spreadsheet, the tests or the production code. The only files you
  create are under `.audit-rule-qx/` and the report copy beside the spreadsheet.
- After any spot-check, the working tree must be exactly as it was (`git status` clean,
  same `HEAD`). If it is not, stop and restore before continuing.
- No requirement is `COVERED` without a passing, existing test node id as evidence.
- Judge against the spreadsheet text. When code and rule disagree, the finding is about
  the tests/code, never a reinterpretation of the rule.
- REVIEWER and VERIFIER are distinct read-only subagents; neither edits files.
- Update the audit file after every group so the run can resume from any point.
- If the session appears unattended, make the most reasonable choice (standard audit, all
  sheets), record assumptions in the report's Summary, and continue.