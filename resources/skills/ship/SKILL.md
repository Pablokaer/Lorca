---
name: ship
description: Take the current work to a shippable state in one go - check the diff, run lint/typecheck/tests, fix what fails, write a clean commit, push the branch and open a PR. Use with /ship, "ship it", "get this ready to merge".
---

# /ship — from working tree to an open PR

Goal: leave the branch pushed with a PR open, every check green, and nothing surprising in the diff.
Arguments (optional): a short note about the change, or `--no-pr` to stop after pushing.

## 1. Understand what is being shipped
- `git status` and `git diff` (plus `git diff --staged`). Read the whole diff.
- If on the default branch (`main`/`master`/`develop`), create a branch first: `git switch -c <type>/<short-slug>`.
- Remove anything that should not ship: debug prints, commented-out code, stray files, secrets, `.env` files. If a secret was ever committed on this branch, stop and tell the user.

## 2. Run the project's own checks
Find them in this order: `package.json` scripts, `Makefile`, `pyproject.toml`/`tox.ini`, `*.csproj`/`*.sln`, `Cargo.toml`, `go.mod`, CI files in `.github/workflows` or `azure-pipelines.yml`.
Run, in order and only what exists: formatter → linter → type checker → unit tests → build.
- When something fails, fix the cause in the code, not the check. Never disable a test, add `skip`, or loosen lint rules to get green.
- Re-run until everything passes. If a failure is unrelated to this change and was already failing on the base branch, note it and continue.

## 3. Commit
- Stage deliberately (`git add -p` style thinking: only what belongs to this change).
- Message: Conventional Commits — `type(scope): summary` in imperative mood, ≤ 72 chars, then a body explaining *why*.
- Commit under the git identity already configured in the repo. Do not change `user.name`/`user.email`, do not pass `--author`, and do not add `Co-Authored-By`, "Generated with", or any other attribution lines.

## 4. Push and open the PR
- `git push -u origin HEAD`.
- Unless `--no-pr`: open a PR with the platform CLI that matches the remote (`gh pr create` for GitHub, `az repos pr create` for Azure Repos, `glab mr create` for GitLab). If the CLI is missing or not logged in, print the ready-to-paste title and body instead.
- PR body: what changed, why, how it was tested, risks / follow-ups.

## 5. Report
End with: branch name, commit hash(es), checks run and their results, PR link (or the text to paste).
