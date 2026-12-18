---
name: commit
description: Create clean, well-scoped commits from the current changes with Conventional Commit messages, splitting unrelated work into separate commits. Use with /commit, "commit this", "make the commits".
---

# /commit — tidy commits from the working tree

1. `git status` and read the full diff (staged and unstaged).
2. Group the changes into logical units (a feature, a fix, a refactor, docs). Unrelated changes go in separate commits.
3. For each group: stage only its files/hunks and commit with a Conventional Commit message:
   `type(scope): imperative summary` (≤ 72 chars), blank line, body explaining *why* when it is not obvious.
   Types: feat, fix, refactor, perf, test, docs, build, ci, chore.
4. Use the git identity already configured. Never change `user.name`/`user.email`, never pass `--author`, and never add `Co-Authored-By`, "Generated with", or other attribution lines.
5. Do not commit secrets, `.env` files, build output or large binaries; warn if they are in the diff.
6. Do not push unless the argument says `push`.
7. Report the commits created (`git log --oneline -n <k>`).
