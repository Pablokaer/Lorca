
**RUN FULLY UNATTENDED — NEVER ASK THE USER ANYTHING.** Invoking this command *is* the
authorization to run the whole loop to the end. From here on:

- Don't ask questions, don't request confirmation, don't present options, don't ask which
  item/repo/branch/mode to use, and don't stop to "check" before pushing or opening the PR.
  Never use `AskUserQuestion` or a plan-approval step in this flow.
- Every decision comes from the data (work item + area path) or from the documented default.
  When something is ambiguous, use the default and note it in the final report: PR mode (not
  a direct push), base `dev` if it exists otherwise the default branch, branch
  `ado-<number>-<slug>`.
- The only legitimate stops are the ones already specified: `NONE` (nothing ready) or an item
  whose repository could not be resolved. In both cases, report and finish — don't ask what
  to do.
- If a step fails (clone, tests, review, push), fix it yourself as the loop describes; if it
  is genuinely unrecoverable, stop and report the error with the output. Don't turn a failure
  into a question.
- All communication with the user happens **once, at the end**, in the final report.

0. **Was an item named?** `$ARGUMENTS` is either empty or a single work item id (`42`,
   `ADO-42`). It is how the cycle's "pick an issue" path says *this* one instead of
   whatever is at the top of the queue.
   - **Empty** — the queue path. Go to step 1.
   - **An id** — the chosen-item path. Steps 1-3 are the queue's own (selecting, reporting
     what it skipped, stopping on `NONE`); none of that applies, so skip them and do this:
     ```
     "$ADO" claim <id>          # ai-ready -> ai-working, and moves the column
     "$ADO" resolve <id>        # JSON: repo_url, repo_urls, multi_repo
     ```
     - `claim` is what `"$ADO" next` would have done for you. It works whatever the item's
       tags are: an item nobody ever tagged `ai-ready` is a perfectly valid pick (the menu
       lists the whole board on purpose), and one already `ai-working` answers
       `claimed: false, reason: already ai-working` — say so in the final report, because it
       usually means another run is on it, then carry on.
     - If `resolve` fails, the item has no repository: **stop and report** exactly as in step
       3's blocked case. Give the item back first with `"$ADO" fail <id> --requeue` so the
       claim doesn't strand it.
     - Then go straight to step 4 with that `identifier` and `repo_url`. Everything from
       there — the `/work-issue` procedure, the `finish` in step 5, the `fail` in step 6 — is
       identical; the only difference is *which* item you are holding.
     - `LOOP_REPOS` still applies to every other command; the caller sets it to this item's
       own repo (every repo it names, when the item is an integration one), so nothing needs
       widening. Don't unset it.

1. Run `"$ADO" next` at the orchestrator root. It selects the next work item
   that is `ai-ready`, is not `ai-working`, is not in a closed state, and whose repository is
   resolvable — and then **claims** it (swaps `ai-ready` → `ai-working`) so nobody else picks
   it up. It prints
   `{ "identifier", "id", "repo_url", "repo_source", "project", "title", "type", "url",
   "blocked": [...], "out_of_scope": [...] }`, or the line `NONE`.
   - **Repo scope:** if `LOOP_REPOS` is set (the cycle workflow sets it from the repo menu at the
     start of the session), only items whose target repo is in that list are eligible. The
     rest come back under `out_of_scope` — they are left untouched and still `ai-ready`, for
     a session that selected their repo. Report the count; it is not an error and not a
     block. Don't try to widen the scope, and never unset `LOOP_REPOS`.
   - **Project scope:** the loop can be set up for several Azure DevOps projects. The boards
     are read in the order `LOOP_PROJECTS` (else `ADO_PROJECTS`) lists them, and the item's
     own project comes back in `project`. Every later command works it out on its own — the
     repo URL carries it, and an id is looked up organization-wide — so pass ids and URLs as
     they are and never add `--project` to "fix" a project you think is wrong. Like
     `LOOP_REPOS`, never unset or widen `LOOP_PROJECTS`.
   (`"$ADO" next --peek` only peeks, without claiming.)
   - Needs `ADO_PAT`, `ADO_ORG` and `ADO_PROJECT` (or `ADO_PROJECTS`), from the environment
     or `.env`. Without them the command exits with the list of what's missing — report and
     stop, don't try another path.
2. Always report the `blocked` entries (items with no repository configured) — they are
   skipped, not worked.
3. If it prints `NONE`, say there's nothing to do (listing the blocks and, if the session is
   scoped, how many items were out of scope) and stop.
4. Otherwise, execute the `/work-issue` procedure for that `identifier`, passing `repo_url`
   as the target repo — still unattended, under the rules above.
   - **Integration item** (`multi_repo: true`, i.e. more than one entry in `repo_urls`):
     do **not** pass a target repo at all. `repo_url` is only the first of several, and as a
     positional argument it would win over the item's own `Target-Repos:` line and turn a
     two-repo change into a half-done one. Hand over the `identifier` alone and let
     `/work-issue` read the list from `ISSUE.md`; say in the final report that the item was
     an integration one and which repos it named.
5. On success (PR opened), release the item for review:
   ```
   "$ADO" finish <id> --tag ai-in-review --pr "<PR url>"
   ```
   That drops `ai-working` and moves the item to its **done** state (`Completed` here) — the
   loop's part is over the moment the PR exists, so the board shows it done and the tag
   `ai-in-review` is what says the vote is still pending. The merge (`transitionWorkItems`)
   then finds the item already there. The merge itself is triggered by a human approving the
   PR (auto-complete + the min-approvers policy); if instead a human rejects it, `ado.py
   pr-triage` abandons the PR, **reopens** the item (back to `New`) and returns it as
   `ai-ready` with the rejection recorded — a later run picks it up and must not repeat the
   same approach.
   Report whether auto-complete was armed on the PR: if it wasn't, the repo has no approval
   gate and the PR will sit there until someone completes it by hand.
6. If the loop fails unrecoverably after claiming, **give the item back** before finishing,
   otherwise it stays stuck:
   ```
   "$ADO" fail <id> --reason "<what broke, summarized>"
   ```
   (`--requeue` returns it to `ai-ready` instead of marking `ai-failed`; use it only when the
   failure is clearly transient.)
