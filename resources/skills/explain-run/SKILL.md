---
name: explain-run
description: Review and explain what an agent changed in one run, given the git trees from before and after it - a plain-language summary, file-by-file explanation, possible bugs and what to test. Read-only. Use with /explain-run <before> <after>, or "explain what you did".
---

# /explain-run — review one run and explain it

Arguments: two git object ids, `<before> <after>` (trees Pod recorded around the run). Without them, explain the uncommitted changes (`git diff HEAD` plus untracked files) instead.

Do not edit any file. This is a review.

1. Get the change: `git diff --stat <before> <after>`, then `git diff <before> <after>`. Read the surrounding code where the diff alone is not enough to understand it.
2. Write, in this order and concisely:
   - **In one sentence:** what this run did.
   - **What changed, file by file:** for each file, what was changed and why it was probably needed. Group trivial files (formatting, lockfiles) in one line.
   - **How it works now:** the behaviour after the change, in plain language, as if explaining to a teammate who did not watch the agent.
   - **Risks and possible bugs:** concrete issues with `file:line`, ordered by severity. Say "none found" if so; do not invent problems.
   - **How to check it:** the commands or manual steps that would prove it works.
   - **Questions:** anything that looks unintended or needs a decision.
3. Keep it short enough to read in two minutes. Quote code only when it makes a point clearer.
