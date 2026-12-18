---
name: debug
description: Diagnose a bug methodically - reproduce it, form hypotheses, narrow down with evidence, fix the root cause and add a regression test. Use with /debug <symptom>, "why is this broken", "find this bug".
---

# /debug — evidence first, then the fix

Input: the symptom (error message, wrong output, steps to reproduce).

1. **Reproduce.** Get a reliable, fast reproduction: a failing test, a script, or a command. If you cannot reproduce, say what you tried and what information is missing.
2. **Hypothesise.** List 2–4 plausible causes, ranked. For each, name the observation that would confirm or rule it out.
3. **Narrow down.** Gather that evidence: logs, targeted prints, a debugger, `git bisect` when it worked before. Remove temporary instrumentation afterwards.
4. **Fix the root cause**, not the symptom. Keep the change as small as the cause allows.
5. **Regression test** that fails before the fix and passes after.
6. Run the related tests.
7. Report: root cause in one or two sentences, the fix (file:line), the test added, and anything similar elsewhere in the code that may have the same bug.
