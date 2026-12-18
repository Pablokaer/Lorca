---
name: pr-description
description: Write a clear pull request title and description from the branch's commits and diff - what, why, how it was tested, risks. Use with /pr-description, "write the PR", "describe this PR".
---

# /pr-description — PR text from the branch

1. Base: argument if given, else the default branch. Read `git log --oneline <base>..HEAD` and `git diff <base>...HEAD --stat`, then the diff itself.
2. Write:
   - **Title**: Conventional Commit style, ≤ 72 chars.
   - **What**: 2–5 bullets of user-visible or developer-visible changes.
   - **Why**: the problem or ticket (link work items / issues found in branch name or commits, e.g. `AB#123`, `#45`).
   - **How to test**: exact steps or commands.
   - **Risks & rollout**: migrations, config, breaking changes, feature flags.
   - **Screenshots**: placeholder only if UI changed.
3. No attribution footers. Keep it skimmable.
4. Print it in a fenced block ready to paste. If the user says `open`, create the PR with the CLI that matches the remote (`gh`, `az repos`, `glab`).
