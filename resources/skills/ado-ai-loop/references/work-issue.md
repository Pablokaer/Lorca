
Work the work item **$ARGUMENTS** end to end, in **its** repository. This repo is only the
orchestrator — the code change has to land in the target repo, which comes from the work item
(`Target-Repo:` line) or from the **area path**, via `ado-repo-map.json`.

Run **unattended**: no questions, no confirmations, no menus of options. Every choice comes
from the work item's data or from the documented default (PR mode, base `dev` if it exists,
otherwise the default branch) and becomes a note in the final report. The only stop is the
one in step 0, "repository not resolved". This is mandatory when the flow comes from
`/next-issue`.

All conversation with Azure DevOps goes through `"$ADO" <subcommand>`
(needs `ADO_PAT`, `ADO_ORG` and `ADO_PROJECT` — or `ADO_PROJECTS` — in the environment or in
`.env`). Never use `gh` or the GitHub API — there is no GitHub in this flow.

The loop can be set up for several projects. You never have to say which one: a work item id
is looked up organization-wide and a repo URL carries its project, so `fetch`, `resolve`,
`pr`, `finish` and `fail` all land on the right board on their own. `ISSUE.md`'s `Project:`
header says which one that was.

0. Resolve the task:
   - If `./ISSUE.md` exists (the pipeline writes it), use it as the source. Otherwise,
     generate it: `"$ADO" fetch <id>`.
   - **Read the `## Discussion` section of `ISSUE.md`.** If it records a rejected PR, that is
     the reviewer telling you what not to do again: treat the rejection as a hard constraint
     on this attempt and state in the PR body how the new approach differs.
   - Determine the TARGET REPO, in this order:
     0. a `Target-Repos:` (plural) line in `./ISSUE.md` — it wins over **everything below**,
        including the second argument. That argument carries a single URL, so on an
        integration item it is at best the first of several, and letting it win is how a
        two-repo change silently becomes a half-done one. Go to MODO MULTI-REPO.
     1. the second argument, if given;
     2. the `Target-Repo: <url>` line in `./ISSUE.md`;
     3. `"$ADO" resolve <id> --url-only`.
   - **If no repository resolves, STOP.** Don't guess, don't fall back to another repo.
     Report the area path inspected and the three ways to configure it (item description,
     `ado-repo-map.json`, or renaming the area path) — the `resolve` command itself prints
     that text.
   - **Claim the item:** `"$ADO" claim <id>`. `/next-issue` already claimed it
     (the command answers `claimed: false, reason: already ai-working`, which is fine and
     costs nothing), but a direct `/work-issue <id>` does not — and an item left `ai-ready`
     while you work on it gets picked up by the next run and implemented twice.
   - **`Create-Repo:` mode:** if ISSUE.md contains a line `Create-Repo: <name>`, create the
     repo before continuing:
     ```
     "$ADO" create-repo --name <name>
     ```
     Use the returned `repo_url` as the TARGET REPO. If it fails with "already exists",
     resolve the URL with `"$ADO" repos --all` and carry on.

   - **Multi-repo mode:** if ISSUE.md contains a line `Target-Repos: <url1>, <url2>[, ...]`
     (plural, with the `s`), switch to MULTI-REPO MODE: skip steps 1–5 below entirely and run
     the MULTI-REPO block at the end of this file instead. A singular `Target-Repo:` line keeps
     the normal single-repo flow.
     `"$ADO" fetch` writes **both** header lines for an integration item (`Target-Repo:` with
     the first repo, `Target-Repos:` with the full list): the plural one rules, and the
     singular one is only there for single-repo paths. Never treat an item that has
     `Target-Repos:` as single-repo just because the singular line also exists.

   - **Autonomous mode:** check whether `AI_AUTONOMY=1` is set in the environment or in
     `.env`. If so, note AUTONOMY=true — it is used when opening the PR.

   - Restate in one sentence: the requirement + the target repo (and where it came from) +
     whether the item asks for a direct push or a PR (default: PR).

1. Authenticate git and clone the target repo into a temporary directory (NEVER at the
   project root):
   ```
   "$ADO" git-setup          # Basic header with the PAT, for dev.azure.com only
   WORK_DIR="$(mktemp -d)"
   git clone "<target-repo-url>" "$WORK_DIR"
   cd "$WORK_DIR"
   ```
   - `git-setup` configures the credential in the global git config; the clone and the push
     use the clean URL, with no PAT embedded. If you need an explicit authenticated URL (e.g.
     a runner that doesn't share the git config), use `"$ADO" clone-url <url>`
     — it **contains the PAT**, so never print it in a log or leave it in `git remote`.
   - **Check the repo's shape before working** (fail-closed):
     ```
     "$ADO" repo-init --repo "<target-repo-url>" --check
     ```
     If it exits 1, run `"$ADO" repo-init --repo "<target-repo-url>"` and check again. If
     `repo-init` reports `rejected`, **stop and report** — a repo without `dev` sends the PR to
     `main` without the project policy covering it, and that is a PR with no gate.
   - If the repo is empty (no commits), initialize it and work on the default branch.
   - Otherwise create the branch `ado-<number>-<slug>` from `dev` if it exists, otherwise from
     the default branch.
   - **If that branch name already exists on the remote**, this item is a retry: an earlier
     PR was rejected and abandoned. Don't reuse or force-push over it — the rejected code is
     the reviewer's evidence. Branch off fresh `dev`/default with the next free suffix
     (`ado-<number>-<slug>-r2`, `-r3`, …) and mention in the PR body which attempt this is.

2. Use the `coder` role to implement the requirement (it detects the stack).
3. Use the `test-runner` role. If it fails, go back to `coder`. Repeat until
   `TESTS GREEN` (or `NO TESTS (static)` for a static change).
4. Use the `code-reviewer` role. If it doesn't come back `APPROVED`, fix it and repeat
   from step 3.
5. Commit. Then:
   - **PR mode (default):** push the branch and open the PR:
     ```
     "$ADO" pr \
       --repo "<target-repo-url>" \
       --title "ADO-<n>: <short title>" \
       --head "<branch>" \
       --work-item <n> \
       --body "<summary of what changed and how it was tested>

     Related: AB#<n>"
     ```
     - `--work-item` is what **links** the work item to the PR: it makes the merge transition
       it (`completionOptions.transitionWorkItems`) and, on a rejection, it is the only way
       `pr-triage` finds the item to reopen and requeue. In Azure DevOps **there is no magic
       word** like `Fixes #1`: writing "Fixes ADO-42" in the body links nothing. The `AB#<n>`
       in the text is human convenience only.
     - The command prints JSON with `pull_request_id`, `url` and `work_item`. **Verify that
       `work_item` is not `null`.** If it is, the item wasn't linked: redo the link using
       `"$ADO" pr-list --repo <url>` to find the PR and report the failure —
       don't end the loop with a PR that has no work item, because the merge won't close
       anything.
     - **Auto-complete is the default** and needs no flag: `"$ADO" pr` arms it so that the
       human's *Approve* is what merges the PR — the loop never merges anything by hand.
       It is armed **only** where a blocking min-approvers branch policy covers the target
       branch; without that policy ADO would merge instantly, so the command deliberately
       leaves auto-complete off and says so in `auto_complete_note`. Read that field:
       - `auto_complete: true` → nothing else to do, the PR waits for the vote.
       - `auto_complete: false` with a note → report it verbatim in the final report, and
         name the fix: `"$ADO" policy-ensure --repo "<url>"`. Do **not**
         complete the PR yourself and do not retry with a different flag.
       Pass `--no-auto-complete` only if the work item explicitly asks for a manual merge.
   - **Direct push mode** (only if the item explicitly asks for it): push to the default
     branch and then close the item:
     `"$ADO" finish <n> --pr "<commit url>"`.

6. **Always clean up** the working directory after the PR is opened (or after the push):
   ```
   cd "$ORCHESTRATOR_ROOT"
   rm -rf "$WORK_DIR"
   ```
7. Report: work item (id and title), area path, target repo and where it came from, branch,
   PR URL, whether the work item ended up linked, whether auto-complete got armed (and the
   note if it didn't), and the default decisions you made.

Notes:
- The `ai-working` tag is removed by the caller (the pipeline runs
  `"$ADO" finish --tag ai-in-review`, and `/next-issue` does the same at the end), and that
  same command is what moves the item to its **done** state now that the PR is up. Don't
  touch tags or the state here.
- **The human's vote is the only gate.** Approve merges the PR (auto-complete); the item is
  already in its done state, so the merge's `transitionWorkItems` has nothing left to move.
  Reject makes the next `"$ADO" pr-triage` abandon the PR, reopen the item (back to `New`)
  and return it to `ai-ready` with the rejection as a comment. Never vote on your own PR and
  never complete it — `"$ADO" pr-approve`/`pr-complete` are not part of this command.
- PR validation in the target repo is an Azure Repos **branch policy**, configured once per
  repository (see `assets/templates/ado/pr-validate.yml`). This command does not provision CI in the
  target.

---

## MULTI-REPO MODE

This block runs when ISSUE.md contains `Target-Repos:` (plural). It replaces steps 1–5 of the
normal flow entirely.

### MR-0. Prepare the multi-repo workspace

```
"$ADO" git-setup
WORK_DIR="$(mktemp -d)"
mkdir -p "$WORK_DIR/repos"
mkdir -p "$WORK_DIR/_context"
```

Parse the repo list from `Target-Repos:` in ISSUE.md:
- split on commas, semicolons or newlines
- trim spaces and drop empty entries
- the result is REPO_URLS

Parse the read-only context repos from `Context-Repos:`, if present.

### MR-1. Clone every repo

For each URL in REPO_URLS:
```
REPO_NAME=$(basename "<url>")
git clone "<url>" "$WORK_DIR/repos/$REPO_NAME"
```

For each URL in Context-Repos (if any):
```
CONTEXT_NAME=$(basename "<url>")
git clone --depth 1 "<url>" "$WORK_DIR/_context/$CONTEXT_NAME"
```

If any clone fails, report and STOP — never carry on with a partial set of repos.

For each freshly cloned repo, create the branch `ado-<number>-<slug>` from `dev` if it
exists, otherwise from the default branch. If the branch already exists on the remote (a
retry after a rejected PR), use the next free suffix (`-r2`, `-r3`, …).

### MR-2. Plan with the `multi-repo-planner` role

Run the `multi-repo-planner` role (references/agents/multi-repo-planner.md) with this prompt
(fill in the placeholders):

```
ISSUE.md:
<full content of ISSUE.md>

Target repos cloned at:
<for each repo: "- <repo_name>: $WORK_DIR/repos/<repo_name>">

Context repos cloned at (read-only):
<for each context repo: "- <context_name>: $WORK_DIR/_context/<context_name>">
(omit this section when there are no context repos)
```

It returns a JSON array with the plan. Parse it and order the repos by `depends_on` — repos
with no dependencies go first. If A depends on B, B is implemented and committed before A
starts.

### MR-3. Implement repo by repo (in plan order)

For each element of the plan, in dependency order:

**MR-3a.** `cd "$WORK_DIR/repos/<repo_name>"`

**MR-3b.** Run the `coder` role with this prompt:
```
You are working in: $WORK_DIR/repos/<repo_name>
Your task (from the multi-repo planner):
<element.instructions>

Full ISSUE.md for reference:
<content of ISSUE.md>

Context repos available read-only at:
<list of $WORK_DIR/_context/<name>, if any>
Other target repos already committed (read them if needed):
<list of $WORK_DIR/repos/<name> for the repos already done>
```

**MR-3c.** Run `test-runner`. If it fails, go back to `coder`. Repeat until `TESTS GREEN`
or `NO TESTS (static)`.

**MR-3d.** Run `code-reviewer`. If it does not return `APPROVED`, go back to `coder` and
repeat from MR-3b.

**MR-3e.** Commit in the current repo:
```
cd "$WORK_DIR/repos/<repo_name>"
git add -A
git commit -m "ADO-<n>: <work item title, summarised for this repo>"
```

Move on to the next element of the plan.

### MR-4. Open PRs in every repo

Once every repo has its commit, for each repo in the list:

```
cd "$WORK_DIR/repos/<repo_name>"
git push origin <branch>
"$ADO" pr \
  --repo "<repo_url>" \
  --title "ADO-<n>: <title> [<repo_name>]" \
  --head "<branch>" \
  --work-item <n> \
  --body "<summary of the changes in this repo>

Part of: AB#<n> (multi-repo — see the other PRs on this item)"
```

Keep the `pull_request_id` of every PR returned.

**If AUTONOMY=true:** right after opening each PR:
```
# Make sure the gate accepts the creator's vote
"$ADO" policy-ensure --repo "<repo_url>" --autonomous
# Approve the PR with the loop's identity
"$ADO" pr-approve --repo "<repo_url>" --pr <pull_request_id> --vote approve
```
If `policy-ensure --autonomous` **refuses** with "scoped to the whole project", stop there and
report: the gate covering this repo is project-wide, and autonomous mode on this repo is only
possible by removing human approval from **every** repo. Do not work around it with a
repo-scoped policy — ADO requires every applicable policy to pass, and the project one would
still block. Leave the PR open for a human vote and say why.
Auto-complete (already armed by `"$ADO" pr`) picks up the approval and completes the merge.
Check with `"$ADO" pr-list --repo "<repo_url>"` whether the PR completed (the merge is not
instant: if it still shows active, check again before concluding it failed — do not block on
a foreground `sleep`).
If the merge did not complete on its own, run:
```
"$ADO" pr-complete --repo "<repo_url>" --pr <pull_request_id>
```

### MR-5. Close the work item and clean up

```
"$ADO" finish <n> --tag ai-in-review
cd "$ORCHESTRATOR_ROOT"
rm -rf "$WORK_DIR"
```

### MR-6. Final report

For each repo: name, branch, PR URL, whether the PR is linked to the work item, whether
auto-complete was armed, whether AUTONOMY completed the merge. The work item's final state.
Any decision the planner made that diverged from the item.
