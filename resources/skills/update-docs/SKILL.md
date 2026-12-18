---
name: update-docs
description: Bring README and docs in line with the code - commands, config, env vars, APIs - after a change or on demand. Use with /update-docs, "update the docs", "the README is out of date".
---

# /update-docs — docs that match the code

1. Scope: the changes on this branch (default) or the whole repo with argument `full`.
2. Check every place the docs make a claim the code can contradict: install/run/test commands, scripts, env vars and config keys, CLI flags, API endpoints and payloads, folder structure, version requirements.
3. Fix what is wrong or missing; delete what no longer exists. Keep the existing tone and structure. Prefer short examples that actually run.
4. Do not invent behaviour: if you cannot confirm something from code, flag it instead of writing it.
5. Report the files changed and a one-line summary per change.
