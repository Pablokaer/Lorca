---
name: secret-scan
description: Find secrets (API keys, tokens, passwords, private keys) in the project's working tree and git history, and report each with its location, severity and what to do. Use with /secret-scan or "scan for leaked secrets".
---

# /secret-scan — leaked secrets

Scope: this repository's files and history. Read-only.

1. If `gitleaks` is installed: `gitleaks detect --no-banner --redact`. If `trufflehog` is installed: `trufflehog git file://. --only-verified`. Install `gitleaks` if it is quick to in this sandbox; otherwise grep the tree for key patterns (AWS `AKIA`, `ghp_`/`github_pat_`, `xox` Slack, `sk-`/`sk-ant-`, `-----BEGIN ... PRIVATE KEY-----`, connection strings, `.env` files tracked by git).
2. For each hit: file and line (or commit), what kind of secret, and whether it is only in history. Redact the value in the report — never print the full secret.
3. A real secret in history is **critical**: say it must be rotated, not just deleted, and point to `git filter-repo` / BFG for removal. Do not change history yourself.
4. Report sorted by severity; "none found" if clean.
