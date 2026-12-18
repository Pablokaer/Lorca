---
name: refactor
description: Refactor a file or module for clarity without changing behaviour - protected by tests before and after. Use with /refactor <target>, "clean this up", "simplify this code".
---

# /refactor — same behaviour, clearer code

Target: the argument. Ask if none is given.

1. Check there are tests covering the target's behaviour. If not, write characterisation tests first (they capture what the code does today) and run them.
2. Plan the refactor in a few bullets and share it before large changes: extract functions, rename for meaning, remove duplication, flatten nesting with early returns, separate I/O from logic, delete dead code.
3. Change in small steps, running the tests after each step.
4. Do not change public APIs, outputs or error messages unless the user agreed.
5. Report: what changed and why, before/after size or complexity if useful, tests run.
