---
name: write-tests
description: Add meaningful tests for a file, function or the current changes using the project's existing test framework and conventions, then run them. Use with /write-tests <target>, "add tests for this", "cover this with tests".
---

# /write-tests — add tests that would catch real bugs

Target: the argument (file, function, folder). Without one, the behaviour changed on this branch.

1. Find the existing test setup: framework, folder layout, naming, fixtures, how mocks are done. Copy those conventions exactly; do not introduce a new framework.
2. List the behaviours to cover before writing: happy path, boundaries (empty, one, many, max), invalid input, error paths, and any bug that was recently fixed (regression test).
3. Write tests that assert observable behaviour, not implementation details. One reason to fail per test; descriptive names (`returns empty list when …`).
4. Mock only true boundaries (network, clock, filesystem, randomness). Prefer real objects inside the unit.
5. Run the new tests and the surrounding suite. A new test should fail if you break the code it covers — sanity-check at least one by temporarily breaking the code, then restore it.
6. Report: tests added (file + names), what they cover, anything left uncovered and why.
