# Local repo mode

Use this mode when Claude was started **inside a local clone of a product repository** whose
git remote points to Azure Repos (e.g. `C:\Users\me\source\repos\backend-api`, remote
`https://org@dev.azure.com/org/project/_git/backend-api`). The remote decides everything:
the organization, the project, and the one repository the loop is allowed to touch. The user
does not have to name an item or a repo — the loop finds this repo's work items and works them.

What changes compared with the orchestrator mode:

| | Orchestrator mode | Local repo mode |
| --- | --- | --- |
| Org / project | `.env` | the git remote (`local-env`) |
| Repo scope | everything, or `LOOP_REPOS` | this repo only (plus `--extra-repo` ones) |
| Where code is written | fresh clone in `mktemp -d` | a **git worktree** of the local clone in `mktemp -d` |
| Git auth for push | `"$ADO" git-setup` | the user's own git credentials (already working in this clone) |
| Access | `ADO_PAT`, else existing access | existing access (the same git sign-in that pushes this clone); a PAT only as fallback, never stored in the product repo |

## L-0. Detect the repo and scope the session

From the folder Claude was started in:

```bash
eval "$("$SKILL_DIR/scripts/local-env" --shell)"
```

It exports `LOCAL_REPO_ROOT`, `LOCAL_REPO_URL`, `LOCAL_REMOTE`, `ADO_ORG`, `ADO_PROJECT`,
`ADO_PROJECTS`, `LOOP_PROJECTS`, `LOOP_REPOS` and `DEFAULT_TARGET_REPO`.

**This clone is the target repo.** Don't ask which repo to work in and don't wait for a repo
URL: `DEFAULT_TARGET_REPO` makes every item of this project resolve here unless the item itself
says otherwise — a `Target-Repo(s):` line, an `ado-repo-map.json` entry, or an area path whose
second segment is the name of another existing repo. Those items resolve elsewhere and are
reported as out of scope, not worked. Wherever a workflow takes an optional repo URL
(`/work-issue <id> [repo-url]`, `/hunt-bugs [repo-url]`), omit it or pass `$LOCAL_REPO_URL`. Run `"$SKILL_DIR/scripts/local-env"` without
`--shell` to see the same thing as JSON. If it fails with "No Azure Repos remote found", this
is not a local-repo session: say so and fall back to the orchestrator workflows.

Integration items (`Target-Repos:` with several repos) are only eligible when **every** repo
they name is in scope. If the user wants those too, add the other repos once, at this step:
`local-env --shell --extra-repo <url> [--extra-repo <url>]`. Never widen the scope later.

Shell state may not survive between tool calls: when it doesn't, prefix each `"$ADO"` call
with the same `eval` line (it is cheap and idempotent).

Then check the chain, claiming nothing:

```bash
"$ADO" list            # this repo's open work items (the board, scoped)
"$ADO" next --peek     # the item the loop would take first
```

No PAT is needed when the clone can already talk to Azure DevOps: `ado.py` reuses the
machine's existing access (git credential helper / Git Credential Manager, `az login`, pipeline
token), verified against the remote's organization. Confirm it once, before the first `"$ADO"`
call:

```bash
"$SKILL_DIR/scripts/ado-auth"          # ADO_ORG comes from local-env; prints source + user only
```

- `"ok": true` → say in one line where access comes from and continue. Never ask for a PAT.
- `"ok": false` → `git fetch` in this clone works but the helper keeps no reusable secret (an
  SSH remote, or a helper that only answers git itself). Suggest `az login` or one HTTPS sign-in
  through Git Credential Manager; a PAT in `$ORCHESTRATOR_ROOT/.env` (default
  `~/.ado-ai-loop/.env`, filled in by the user themselves, never pasted into the chat) is the
  last option. Then stop.

A Python `JSONDecodeError` traceback from `"$ADO"` means Azure DevOps answered with a sign-in
page: the credential in use is expired or belongs to another organization. Say that and stop.

## L-1. Identify the work

Start the report with the target: "Target repo: <repo> (<org>/<project>), from this clone's
`<remote>` remote." Then report, in one short message, what `"$ADO" list` returned for it: the `ai-ready` items
(the queue, in the order `next` would take them), and how many others are on the board but not
ready. Items that resolve to another repo are not listed — that is the scope working, not an
error.

- If the user named items ("work 42 and 57"), work exactly those, in that order, each through
  `references/next-issue.md` with the id (claim path). An item that resolves to a different
  repo is refused by the scope: report it and skip it.
- Otherwise drain the queue: run the `references/next-issue.md` queue path repeatedly until it
  prints `NONE`, or until the number of items the user asked for is done.

From here on the run is unattended, exactly like the orchestrator mode.

## L-2. Override for the work-issue procedure (single-repo items)

Follow `references/work-issue.md` step 0 as written (fetch `ISSUE.md`, read the Discussion,
claim, detect modes). Write `ISSUE.md` into the work directory, not into the user's checkout:
`"$ADO" fetch <id> --out "$WORK_DIR/ISSUE.md"` once `$WORK_DIR` exists, or fetch it into a temp
file first. Then **replace step 1 and step 6** with the following; steps 2–5 are unchanged and
run inside `$WORK_DIR`.

**Step 1 (local):**

```bash
git -C "$LOCAL_REPO_ROOT" fetch "$LOCAL_REMOTE" --prune
"$ADO" repo-init --repo "$LOCAL_REPO_URL" --check \
  || "$ADO" repo-init --repo "$LOCAL_REPO_URL"          # rejected -> stop and report
BASE=dev
git -C "$LOCAL_REPO_ROOT" symbolic-ref -q "refs/remotes/$LOCAL_REMOTE/HEAD" >/dev/null \
  || git -C "$LOCAL_REPO_ROOT" remote set-head "$LOCAL_REMOTE" --auto >/dev/null
git -C "$LOCAL_REPO_ROOT" ls-remote --exit-code --heads "$LOCAL_REMOTE" dev >/dev/null \
  || BASE="$(git -C "$LOCAL_REPO_ROOT" symbolic-ref --short "refs/remotes/$LOCAL_REMOTE/HEAD" | sed "s#^$LOCAL_REMOTE/##")"
BRANCH="ado-<n>-<slug>"      # if it exists on the remote: -r2, -r3, … (a retry; never reuse it)
WORK_DIR="$(mktemp -d)"
git -C "$LOCAL_REPO_ROOT" worktree add -b "$BRANCH" "$WORK_DIR" "$LOCAL_REMOTE/$BASE"
cd "$WORK_DIR"
```

- The worktree shares the clone's objects and credentials but has its own files, so the
  user's current branch, uncommitted changes and untracked files are never touched. Never
  `checkout`, `stash`, `reset` or `clean` in `$LOCAL_REPO_ROOT` itself.
- Use `"$ADO" git-setup` only if a push from the worktree fails for lack of credentials — it
  edits the user's global git config, so mention it in the report when you do.
- Check that a branch name is free with
  `git -C "$LOCAL_REPO_ROOT" ls-remote --exit-code --heads "$LOCAL_REMOTE" "$BRANCH"`
  (exit 2 = free) and that no local branch has that name either.
- Pass the role prompts `$WORK_DIR` as the working directory and `$WORK_DIR/ISSUE.md` as the task.
- Commit inside `$WORK_DIR`, then push with `git push -u "$LOCAL_REMOTE" "$BRANCH"` and open
  the PR with `"$ADO" pr --repo "$LOCAL_REPO_URL" --head "$BRANCH" --work-item <n> …` exactly
  as step 5 says (and check `work_item` and `auto_complete` in its output).

**Step 6 (local cleanup), always, on success or failure:**

```bash
cd "$LOCAL_REPO_ROOT"
git worktree remove --force "$WORK_DIR"
git branch -D "$BRANCH"      # only after the push succeeded: the branch lives on the remote
git worktree prune
```

If the push failed, keep the local branch (it holds the only copy of the work) and say so in
the report, with its name.

## L-3. Multi-repo items

In MULTI-REPO MODE (`references/work-issue.md`), the repo that is this clone gets a worktree
at `$WORK_DIR/repos/<repo-name>` (same command as above, with that path) instead of a clone;
every other repo is cloned as written there. Clean up each worktree as in step 6.

## L-4. Other workflows from the local clone

- **PR votes:** `"$ADO" pr-triage --branch-prefix ado- --complete-approved` (already scoped to
  this repo by `LOOP_REPOS`). Run it before draining the queue so rejected items come back first.
- **Bug hunt:** `references/hunt-bugs.md` with `$LOCAL_REPO_URL` as the target. Instead of the
  clone in its step 1, use a detached worktree:
  `git -C "$LOCAL_REPO_ROOT" worktree add --detach "$HUNT_TMP/clone" "$LOCAL_REMOTE/$BASE"`,
  and remove it with `git worktree remove --force` at the end.
- **Full cycle:** §4 of SKILL.md with the repo list = `$LOOP_REPOS`.

## Final report (per item)

Work item id and title, branch, PR URL, whether the item ended up linked, whether
auto-complete was armed (and its note if not), the base branch used, and confirmation that the
local checkout was left as it was (`git -C "$LOCAL_REPO_ROOT" status --short` before vs after).
