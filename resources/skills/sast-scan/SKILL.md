---
name: sast-scan
description: Run static analysis on the project's own source for security flaws (injection, unsafe calls, path traversal, weak crypto, deserialization, SSRF, XSS) and report them with file:line and a fix. Use with /sast-scan or "static security analysis".
---

# /sast-scan — static analysis of this project's code

Scope: source files in this repository. Read-only.

1. Prefer a real scanner if available: `semgrep --config auto --error --quiet` (Node/Python/Go/Java/…), `bandit -r .` (Python), `gosec ./...` (Go), `brakeman` (Rails). If none is installed and `semgrep` can be installed quickly in this sandbox, install it; otherwise review the code by hand.
2. Also read the code yourself for issues a scanner misses, focusing on changed and security-sensitive files:
   - Injection: SQL built by concatenation, shell with user input, template injection, `eval`.
   - Path traversal, SSRF, unsafe deserialization (pickle, BinaryFormatter, YAML load).
   - AuthN/AuthZ: missing checks, IDOR, trusting client-supplied roles.
   - XSS: `innerHTML`, `dangerouslySetInnerHTML`, unescaped templates.
   - Crypto: MD5/SHA1 for passwords, hard-coded keys, `Math.random` for tokens, disabled TLS verification.
   - Logging of secrets or personal data.
3. Report findings sorted by severity: severity, file:line, the issue, and the fix. Deduplicate scanner noise. Say "none found" rather than inventing issues. Do not edit files.
