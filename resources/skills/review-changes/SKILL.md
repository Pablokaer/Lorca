---
name: review-changes
description: Review the current branch's changes like a senior engineer - correctness bugs first, then design, tests and readability - and report findings with file:line and suggested fixes. Use with /review-changes, "review my changes", "review this branch".
---

# /review-changes — code review of the branch

Base: the argument if given (a branch, tag or commit), otherwise the merge-base with the default branch. Review `git diff <base>...HEAD` plus uncommitted changes.

Read every changed file in full where the diff is not enough context. Then report, in this priority order:

1. **Bugs** — wrong logic, off-by-one, null/undefined paths, race conditions, unhandled errors, broken edge cases, behaviour changes the author probably did not intend. For each, give a concrete input that breaks it.
2. **Security** — anything `/security-check` would flag.
3. **Tests** — changed behaviour without a test; tests that do not actually assert the behaviour.
4. **Design** — leaky abstractions, duplicated logic, functions doing too much, naming that misleads.
5. **Nits** — only if they matter; group them in one line each.

Format each finding as: `severity · file:line — problem → suggested fix`.
Do not pad the review: if a category has nothing, skip it. End with an overall verdict (approve / approve with comments / request changes) and ask whether to apply the fixes.
