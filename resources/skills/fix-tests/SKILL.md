---
name: fix-tests
description: Run the test suite (or CI checks), find why tests fail, fix the root cause and re-run until green - without skipping or weakening tests. Use with /fix-tests, "tests are failing", "fix the build", "CI is red".
---

# /fix-tests — get the suite green honestly

1. Run the project's test command (find it in package.json / Makefile / pyproject / CI config). If an argument names a test or file, start there.
2. For each failure, read the full error and stack trace, then the code under test. Decide which is wrong: the code, the test, or the environment (missing service, env var, stale snapshot, flaky timing).
3. Fix the root cause:
   - Code wrong → fix the code.
   - Test outdated because behaviour intentionally changed → update the test and say so.
   - Flaky → remove the source of flakiness (fake timers, deterministic seeds, awaiting the right condition), never just add retries or sleeps.
4. Never: delete tests, add `.skip`/`xfail`, loosen assertions, or catch-and-ignore errors to make things pass.
5. Re-run the full suite. Repeat until green or until a failure needs a decision from the user.
6. Report each failure: cause → fix (file:line).
