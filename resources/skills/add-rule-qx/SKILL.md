---
name: "add-rule-qx"
description: "TDD implementation of Q(ID) validation rules from a specification spreadsheet (e.g. AIFMD/AIF 2025): on every run asks for the document name and folder, implements each row with tests, agent review and one commit per issue, then audits all the work. Use with /add-rule-qx."
---

# /add-rule-qx — TDD implementation of Q(ID) rules from a spreadsheet

You will implement, using TDD, the validation rules described in a specification
spreadsheet, one row at a time, with agent review and one commit per rule linked to
its issue. The work has two mandatory, sequential phases: **Phase 1 (implementation)**
and **Phase 2 (audit of everything Phase 1 produced)**. A run can be long (dozens or
hundreds of rows), so it is designed to be **resumable**: progress lives in a ledger file
inside the repository, not only in this conversation.

**Language:** everything you write — questions to the user, summaries, test names, code
comments, commit messages, agent instructions and the final report — must be in
**English**, regardless of the language the user or the spreadsheet uses. Commit
messages are always in English.

**Where the time goes.** Over a long run, the cost is dominated by two things: how many
times the whole test suite runs, and how much context every REVIEWER/PROGRAMMER call has
to re-read. The rules below are written to keep both low without weakening any guarantee:
the row's own test file is the fast feedback loop, the full suite runs only at the two
points where "nothing else broke" actually has to hold (before a commit and before a push),
and agents get the *diff* of the row, not whole files.

## Run variables

This skill has no fixed document. On every invocation of `/add-rule-qx` the two
variables below are filled from the user's answers and replace every occurrence of
`{{document_name}}` and `{{document_path}}` in this text. Never reuse values from a
previous run without asking again.

```
var char document_name = {{document_name}}   # e.g. "AIF2025_rules.xlsx"
var char document_path = {{document_path}}   # e.g. "~/Documents/AIFMD/spec"
```

## Step 0 — Initial questions (mandatory, in this order, one at a time, on every run)

1. Ask: **"What is the name of the document (spreadsheet) that contains the rules to implement?"**
   Store the answer in `{{document_name}}`.
2. Ask: **"What is the local path (folder on your computer) where this document is located?"**
   Store the answer in `{{document_path}}`.

Do not ask anything else before these two questions and do not start exploring files
until both answers are in. Use the ask-user-question tool when available. Confirm both
values in one line ("Document: … | Folder: …") before proceeding.

3. **Check for an interrupted run.** Look in the repository for
   `.add-rule-qx/<document_name>.ledger.json` (see "The ledger" below). If it exists and
   its `status` is not `complete`, show the user a one-paragraph summary — phase reached,
   last row finished (Q(ID)), how many rows are `OK` / `OPEN GAPS` / `SKIPPED`, and how
   many local commits are not yet on the remote (`git log origin/<branch>..HEAD`) — and
   ask: **"Resume from the row after <Q(ID)> in <phase>, or start over?"** On *resume*,
   first push those unpushed commits (they belong to a sibling group that was cut short;
   there is no more fixing to do on them), then skip Step 1.5–1.8 and jump to the first
   unfinished row of the recorded phase. On *start over*, archive the old ledger and rows
   file as `<document_name>.ledger.<timestamp>.json` / `.rows.<timestamp>.json` and
   proceed normally. Resuming matters because a session can drop in the middle of row 40
   of 120; redoing 39 rows wastes hours and risks duplicate commits.

## Step 1 — Preparation (after both answers)

1. **Locate the spreadsheet** `{{document_name}}` in `{{document_path}}` (a folder on the
   user's computer connected to this session, or the repository open in the IDE). If the
   folder is not connected, request access to it. If the file cannot be found, ask for the
   full path or an attachment. Never modify the spreadsheet.
2. **Read the spreadsheet structure.** Row 1 is the header. Identify:
   - the `Q(ID)` column (rule identifier, e.g. `Q61a`) — it defines the target test file;
   - the column holding the **rule text** to implement;
   - the `Issue` column (issue ID in the remote repository, e.g. `#123` / `PROJ-123`);
   - other useful columns (field, type, severity, expected error message…).
   If more than one sheet is a candidate or the rule column is ambiguous, confirm with the
   user before proceeding.
3. **Determine the final Q(ID).** It varies per document: it is the `Q(ID)` of the **last
   non-empty data row** in that column. Show the user the sheet, the detected columns, the
   first and last Q(ID) and the total number of rows, and get confirmation before starting.
4. **Extract the rows once.** Write every data row (row number, Q(ID), Issue, rule text
   and the other useful columns) to `.add-rule-qx/<document_name>.rows.json`. From here on,
   you and every agent read rows from this file; nobody reopens the `.xlsx` again. Opening
   a spreadsheet is slow and each open is a chance to misread a cell differently.
5. **Explore the repository** you are running in (IDE / open repo) before any change: repo
   path, current branch, remote, test folder, test framework, **the command that runs one
   test file** and **the command that runs the full suite**, per-Q(ID) file naming (e.g.
   `test_Qxx_enhanced.py`), import/fixture/assert style. Follow that pattern in everything
   you create. If something cannot be inferred (e.g. no repo open), ask. Also check whether
   an issue tracker is reachable (a `gh`/`glab` CLI that authenticates, or a
   GitHub/GitLab/Jira connector in this session) — the final report is posted to the
   issues when it is.
6. **Map rows to test files and form sibling groups.** Rows whose Q(ID) share the same
   base (`Q61`, `Q61a`, `Q61b`…) land in the same test file and usually reference each
   other. Build a map `Q(ID) → test file → sibling group` (a row with no siblings is a group
   of one). The group serves three purposes: the reviewer receives the sibling rules so
   contradictions are caught while the file is open; **the group is the unit of push** —
   commits stay local until every row of the group has been processed, so a defect in
   `Q61` that only `Q61a` reveals can still be folded into `Q61`'s own commit; and in Phase
   2 **the group is the unit of review**, one reviewer call per test file instead of one
   per row.
7. **Scan for rules already covered.** For every row, look in its target test file (and
   the related production code) for existing tests that already exercise the rule: same
   condition, same field, same expected outcome, or a comment/docstring citing the Q(ID) or
   the issue. Specs get re-issued and rows get re-run, so this is common. Record candidates
   in the ledger as `maybe-covered`; Phase 1 confirms them (step 2 below) instead of
   blindly writing duplicate tests and empty commits.
8. Create a task list (one task per spreadsheet row) and **initialise the ledger** (below).

### The ledger

A single file, `.add-rule-qx/<document_name>.ledger.json`, committed to the repository
alongside the rows' commits (it is small, and having it in git means a resume works from
any machine). It holds: `document_name`, `document_path`, `final_qid`, `phase`, `status`
(`in-progress` / `complete`), `last_row_done`, `unattended` (bool), and one entry per row
with `qid`, `issue`, `rule_summary`, `test_file`, `group` (sibling group id), `phase1`
(`commit`, `rounds`, `result`), `phase2` (`commit`, `rounds`, `result`), `open_gaps`
(list, verbatim), `status` (`pending` / `OK` / `OPEN GAPS` / `SKIPPED`) and `notes`.
Update it **after every row**, in the same commit as that row when there is one. The
final report is rendered from it. Whether a commit has been pushed is **not** stored: it
is always derived from `git log origin/<branch>..HEAD`, which is free and cannot drift.

### Test-run budget (both phases)

- **Fast loop = the row's test file only.** Red, green, refactor and the mutation check
  all run just `test_Qxx*` (the command found in Step 1.5). That is where the signal is.
- **Full suite = exactly twice per row at most:** once immediately before the row's
  commit, and once immediately before a group push. If the row ends without a commit
  (`already covered`, `SKIPPED`) no full run is needed. "Nothing that previously passed may
  break" is a property of what gets committed, so checking it at commit time is enough.

### Commit and push discipline (both phases)

- **Commit: once per row, only after the row's review loop has ended** (approval or
  round limit) with a green full suite. Never in the middle of a review loop, never a red
  test, never mixing two Q(ID)s.
- **Push: once per sibling group, when its last row has been processed** (committed,
  `already covered` or `SKIPPED`). Until then the group's commits exist only locally.
- **Folding a late fix into an unpushed sibling commit.** If, while working on `Q61a`, the
  reviewer or the tests show that `Q61`'s commit (same group, not yet pushed) is wrong or
  contradicts the new rule, do not pile a correction on top: make the fix, commit it with
  `git commit --fixup=<Q61 commit hash>`, and before the group's push run
  `git rebase -i --autosquash` over the group's commits only. The result is still one
  clean commit per Q(ID). This rewrite is allowed **only** on commits that have never been
  pushed; a pushed commit is fixed with a new, normal commit.
- If the fix belongs to a row of a group that was **already pushed** (or to a row of a
  different group), commit it separately as
  `[ISSUE] Q(ID): adjust for <other Q(ID)> — <short summary>` using the *corrected* row's
  issue and Q(ID), and push it with the current group.
- At the end of each phase, push anything still unpushed.

### What the agents receive

Every REVIEWER or PROGRAMMER call is a fresh context, so what you hand it is the whole
cost of the call. Default package: the rule text, the sibling rules (text only), the
`git diff` of the row so far (tests + production), and the current gap list if any. Not
the whole test file, not the whole production module. The reviewer may answer
`NEED: <file or symbol>` to ask for more; give exactly that and call it again — this is
cheaper than sending everything every time and keeps the reviewer's attention on what
changed. Give the PROGRAMMER the gap list, the same diff and the pointers the reviewer
asked for; it can read files itself when it needs to.

### Chat output

When the user is present, keep the per-row summaries in the conversation — they are how
the user follows the work. When the session appears unattended (set `unattended: true`
in the ledger), the summaries go into the ledger's `rule_summary` / `notes` only, and the
conversation gets **one line per completed group** ("Q61 group: 3 rows, 3 OK, pushed
`abc123..def456`"). A hundred and twenty messages nobody reads are pure cost; the report
at the end carries all of it anyway.

---

## PHASE 1 — Row-by-row implementation

Start at row 2 (first data row) of the rows file — or at the resume point — and process
**one row at a time, in order**. For each row execute exactly this cycle:

1. **Read.** Read the row from the rows file and, before coding, write a 3-5 line summary
   of what the rule requires: inputs, condition, expected outcome, edge cases, and which
   sibling rows (same group) it relates to. Show it to the user or store it in the ledger
   according to "Chat output".

2. **Check existing coverage.** If Step 1.7 flagged the row `maybe-covered`, invoke the
   **REVIEWER** with the rule text and the existing tests that seem to cover it. If it
   answers `APPROVED`, the rule is already implemented: record `OK (already covered)` in
   the ledger, make no code change and no commit, and move to step 8. If it answers
   `GAPS`, treat the row normally from step 3 — the existing tests are a head start, not
   a substitute.

3. **Locate the Q(ID) test file.**
   - If it exists, add the rule's tests to that file.
   - If it does not exist, create it following the pattern of the existing files
     (imports, fixtures, naming, class/function structure).

4. **TDD (red → green → refactor) — test file only.**
   - Write the tests first, covering the rule: positive case, negative case, boundary
     values, null/empty values and any exception mentioned in the rule text.
   - Run the row's test file and confirm the new tests fail **for the right reason**.
   - Implement the minimum production code to make the tests pass.
   - Run the row's test file again; green.

5. **Mutation check (before any review) — per production branch, test file only.** A
   test that passes proves little unless it also *fails* when the behaviour is broken —
   "test that does not exercise what it claims" is the most frequent gap found in Phase 2,
   and it is cheap to catch here. Take each production branch or condition the row
   introduced (typically 2–4: the check itself, each boundary, the null path), break it
   once (comment it out, flip the comparison, return the wrong branch), run the row's test
   file, and confirm that **at least one new test goes red**; note which. Restore and
   confirm green. A branch that no test catches is a missing test; a new test that never
   goes red under any mutation is not testing the rule. Fix both before the reviewer sees
   the row. One run per mutation, not one per test, gives the same evidence at a fraction
   of the cost. Note in the ledger that the check was done.

6. **Agent review (loop, no intermediate commit).**
   a. Invoke a **REVIEWER** agent (read-only) with the default package (see "What the
      agents receive"). It replies ONLY in one of these formats:
      - `APPROVED` — the tests fully cover the rule; or
      - `GAPS:` followed by a numbered list, each item stating which part of the rule is
        not covered and which concrete test is missing; or
      - `BLOCKED: <reason>` — the rule is ambiguous, contradicts an existing test, or
        contradicts a sibling rule in a way that cannot be resolved from the spreadsheet.
        Giving the reviewer this third answer puts the responsibility for raising doubt on
        the one agent that reads every rule with fresh eyes, instead of burning three
        rounds on something that should have been skipped at once; or
      - `NEED: <file or symbol>` — it wants more context; supply it and re-invoke (this
        does not count as a round).
   b. If `BLOCKED`: revert the row's uncommitted changes (`git checkout`/`restore` on the
      touched files, so the tree is clean for the next row), record the row as `SKIPPED`
      with the reason verbatim, and move to step 8. No commit.
   c. If there are GAPS, invoke a **PROGRAMMER** agent that receives the list and
      fixes/adds only what is needed, keeping the project pattern and the row's test file
      green, and repeating the mutation check for every branch it adds. If a gap is really
      a defect in an earlier sibling's commit, apply the "folding a late fix" rule above.
      **Do not commit the current row at this point.**
   d. Go back to step 6a. Limit: **3 review rounds** per row. If there is still no
      `APPROVED` after the 3rd round, **do not stop and do not ask the user** — a blocked
      run helps nobody, and the work that already passes is worth keeping. Instead:
      - leave the Q(ID) as it stands: keep every test that passes and the production code
        that makes it pass;
      - remove any test that is still red (a red test must never reach the remote), and
        note the gap it was meant to cover;
      - record the row in the ledger as **`OPEN GAPS`**, with the reviewer's last gap list
        copied verbatim (Phase 2 will start from this list);
      - proceed to step 7 and commit the work that exists.

7. **Full suite, then commit (only here, once per row — no push yet).** Run the full
   suite; nothing that previously passed may break. Then make a single commit with ALL
   the row's changes (tests + production code, from every fix round, plus the updated
   ledger). Message (in English):

   - approved row: `[ISSUE] Q(ID): implement rule — <short summary>`
   - row committed at the limit: `[ISSUE] Q(ID): implement rule (open gaps: N) — <short summary>`

   where `[ISSUE]` is exactly the value of the `Issue` column for that row (links the commit
   to the issue) and `N` is the number of gaps still open. Marking the open gaps in the
   message keeps the history honest: anyone reading the log sees that the rule is partially
   covered without opening the report.

8. **Close the row; push if the group is complete.** Confirm the tree is clean. If this
   row is the last of its sibling group: run `git rebase -i --autosquash` over the group's
   unpushed commits if any fixup commits exist, run the full suite once, push, and emit the
   group's one-line status if unattended. Then move to the next row.

**Phase 1 stop condition:** stop when BOTH are true: the row with the final Q(ID)
(determined in Step 1.3) has been processed, **and** the next row is empty in the `Q(ID)`
column. If you find an empty row before the final Q(ID), or the final Q(ID) does not
exist, stop and tell the user instead of continuing. Push anything still unpushed.

When done, set `phase = 2` in the ledger and present the **Phase 1 report**: rows
processed, commit hash per Q(ID)/Issue, number of review rounds per row, rows already
covered, skipped rows (with reason) and rows committed with open gaps (with their gap
lists). Then move automatically to Phase 2.

---

## PHASE 2 — Audit of all Phase 1 work, one sibling group at a time

The role of this phase is to **fully review what Phase 1 produced** and close any gaps
left behind — including the gaps recorded for rows committed at the 3-round limit. Before
any change, re-read the repository pattern (structure, per-Q(ID) naming, framework, test
commands, fixture/assert style) and confirm the full suite is green, the tree is clean and
nothing is left unpushed from Phase 1.

Go through the rows file again, from row 2 to the final Q(ID) (or from the resume point),
**group by group** in spreadsheet order. The rows of a group share one test file, so one
reviewer call over the whole file finds the same gaps as three or four separate calls,
sees cross-rule contradictions that per-row calls miss, and costs a third as much. Rows
marked `SKIPPED` in Phase 1 are not re-opened here — the doubt needs the user, not
another review round. For every group:

1. **Read.** Re-read the group's rules from the rows file and summarise each in 3-5 lines
   (chat or ledger, per "Chat output").

2. **Group review.** Invoke the **REVIEWER** agent (read-only) once with: every rule of
   the group (text), the group's test file, the production code the group's Phase 1
   commits touched (`git show` of those commits is the cheapest way to hand it over), and
   the recorded gap lists of any `OPEN GAPS` rows so the reviewer starts from them rather
   than rediscovering them. It replies ONLY `APPROVED` (whole group), or `GAPS:` with a
   numbered list **where each item names the Q(ID) it belongs to**, or `BLOCKED: <Q(ID)>
   <reason>` per blocked rule, or `NEED: …`. Also consider implementation gaps (missing
   test, test that does not exercise what it claims, behaviour not implemented).

3. **Rows with no gaps:** change nothing, record "no gaps". If such a row was `OPEN GAPS`
   after Phase 1, update its status to `OK` and note that Phase 2 cleared it.

4. **Rows returned `BLOCKED`:** nothing to revert; record the row as `OPEN GAPS` with the
   reason as its note — the Phase 1 commit stays as it is.

5. **Rows with gaps — programmer → reviewer cycle, one row at a time, in order, no
   intermediate commit:**
   a. Invoke the **PROGRAMMER** agent with that row's gap items and the diff; it fixes/adds
      only what is needed, in TDD on the test file (test first, fails for the right
      reason, minimum production code, mutation check per new branch). Phase 1 commits
      are all pushed by now, so a defect found in a sibling's Phase 1 work is fixed with a
      normal separate commit, never a fixup; a fixup is only for a Phase 2 commit of the
      same group that is still unpushed. **Do not commit at this point.**
   b. Invoke the **REVIEWER** again for **that row only**, with the default package.
   c. Repeat until `APPROVED`. Limit: **5 rounds** per row. If there is no approval after
      the 5th round, apply the same rule as Phase 1: keep the tests that pass and their
      production code, remove any test still red, record the row as **`OPEN GAPS`** with
      the reviewer's last gap list verbatim, and commit what exists (step 6). Leaving fixes
      uncommitted would dirty the tree and risk bleeding into the next row's commit, which
      would break the one-row-per-commit rule.
   d. **Full suite, then commit** that row (step 6) before starting the next row with
      gaps.

6. **Commit (once per fixed row — no push yet).** A single commit with all the row's
   fixes (tests + production, from every round, plus the updated ledger). Message (in
   English):

   - approved: `[ISSUE] Q(ID): cover review gaps — <short summary>`
   - at the limit: `[ISSUE] Q(ID): cover review gaps (open gaps: N) — <short summary>`

   where `[ISSUE]` is exactly the value of the `Issue` column for that row.

7. **Close the group.** Clean tree, autosquash any fixups among the group's unpushed
   commits, full suite once if anything was committed, push, one-line status if
   unattended, move to the next group.

**Phase 2 stop condition:** same as Phase 1 (final Q(ID) audited and the next row empty in
`Q(ID)`). Push anything still unpushed, then set `status = complete` in the ledger.

---

## General rules (both phases)

- Never modify `{{document_name}}` or any other file in `{{document_path}}`.
- A commit must never mix changes from different rows/Q(ID)s. The working tree must be
  clean before every row starts; if it is not, find out why before touching anything.
- Commit only after the reviewer's `APPROVED`, or after the round limit (3 in Phase 1,
  5 in Phase 2) with a green full suite. Never commit in the middle of a review loop, and
  never commit a red test.
- Push once per sibling group, never mid-group; rewrite history (fixup/autosquash) only
  on commits that were never pushed. Never force-push.
- Run the row's test file in the loop; run the full suite only before a commit and before
  a push (see "Test-run budget").
- Agents get the rule, the siblings and the diff by default; whole files only on `NEED`.
- All commit messages, code, tests, comments, summaries and reports are written in English.
- If a rule is ambiguous or contradicts an existing test or a sibling rule, do not guess:
  the reviewer answers `BLOCKED`, you record the doubt, revert the row's changes, skip it
  (status `SKIPPED`) and continue; all skipped rows appear in the final report.
- Every new production branch is caught by the mutation check before the reviewer sees
  the row.
- The REVIEWER and PROGRAMMER agents are distinct subagents; the REVIEWER never edits files.
- The ledger is updated after every row and committed with that row. Never let the
  conversation be the only record of progress.
- If the session appears unattended, set `unattended: true`, take the most reasonable
  decision, record the assumption and continue; block only when every alternative has
  irreversible consequences.

## Final report (after Phase 2)

The report is the one place where the user sees the **current state of every rule** after
both phases, so it must be complete (every row of the spreadsheet appears exactly once)
and must reflect the state *now*, not the state after Phase 1. A row that left Phase 1
with open gaps and was cleared in Phase 2 is `OK`; a row that is still partially covered
is not.

Render it from the ledger. Start with the document and folder used in this run
(`{{document_name}}`, `{{document_path}}`), then this table, one line per row of the
spreadsheet, in spreadsheet order:

| Q(ID) | Issue | Rule summary | Phase 1 commit | P1 rounds | Phase 2 result | Phase 2 commit | P2 rounds | Status | Open gaps / notes |
|---|---|---|---|---|---|---|---|---|---|

Column meaning:

- **Phase 1 commit** — short hash, `already covered`, or `—` for a skipped row.
- **Phase 2 result** — `no gaps`, `fixed`, `partially fixed`, or `—` (skipped rows).
- **Status** — the current state of the rule, exactly one of:
  - `OK` — fully covered and committed (approved in Phase 1, already covered, or gaps
    closed in Phase 2);
  - `OPEN GAPS` — committed with partial coverage (Phase 1 and/or Phase 2 hit the round
    limit, or Phase 2 returned `BLOCKED`) and the gaps are still open on the remote;
  - `SKIPPED` — ambiguous or contradictory rule, nothing committed.
- **Open gaps / notes** — empty for `OK` rows (except a short "cleared in Phase 2" or
  "already covered" note). For any other status, the reviewer's last gap list (numbered,
  verbatim) or the `BLOCKED` reason, and in which phase it happened. Do not summarise the
  gaps away; the user needs them concrete enough to act on.

Close the report with a short **"Needs attention"** list repeating only the rows whose
status is not `OK`, so the user can see at a glance what is left to decide — or state
explicitly that every row is `OK`.

### Where the report goes

1. **In the conversation**, as above.
2. **In the repository**, as `.add-rule-qx/<document_name>.report.md` (the same content),
   committed and pushed with the message `add-rule-qx: final report for <document_name>`.
   A report that only exists in a chat window is lost the moment the session closes.
3. **On the issues**, when a tracker was found reachable in Step 1.5: for each distinct
   `Issue` value, post one comment with that issue's rows (Q(ID), status, commit hashes,
   open gaps or skip reason) and a link/path to the report file. Skip this step silently
   if no tracker is reachable, and say so in the conversation report so the user can post
   the comments themselves.