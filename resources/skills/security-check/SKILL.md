---
name: security-check
description: Run a security sweep on the repository or the current diff - leaked secrets, vulnerable dependencies, injection and auth flaws, unsafe config - and report findings ranked by severity with concrete fixes. Use with /security-check, "run the security checks", "is this safe to merge".
---

# /security-check — security sweep

Scope: by default the changes on this branch vs. its base (`git merge-base HEAD origin/HEAD`). With the argument `full`, the whole repository.
Do not change code unless the user asks; this skill reports. Offer the fixes at the end.

## 1. Secrets
- Search the scope for credentials: private keys, `AKIA…`, `ghp_…`, `xox…`, `sk-…`, connection strings, JWTs, passwords in config, `.env` files tracked by git (`git ls-files | grep -i env`).
- If `gitleaks` or `trufflehog` is installed, run it (`gitleaks detect --no-banner`, or `--log-opts` for the branch range).
- A real secret in history is **critical**: say it must be rotated, not just deleted.

## 2. Dependencies
Use whatever matches the stack and is installed: `npm audit --omit=dev` / `pnpm audit` / `yarn npm audit`, `pip-audit`, `dotnet list package --vulnerable --include-transitive`, `cargo audit`, `govulncheck ./...`, `bundle audit`.
Report only high/critical, with the fixed version.

## 3. Code review for common flaws (OWASP-style)
For each changed or relevant file, look for:
- Injection: SQL built by string concatenation, shell commands with user input (`exec`, `child_process`, `subprocess(shell=True)`), template injection, `eval`.
- Path traversal: user-controlled paths joined without normalising and checking they stay inside a root.
- AuthN/AuthZ: endpoints without auth, missing ownership checks (IDOR), trusting client-side roles.
- XSS: `innerHTML`, `dangerouslySetInnerHTML`, unescaped templates.
- SSRF: server fetching user-supplied URLs.
- Crypto: MD5/SHA1 for passwords, hard-coded keys/IVs, `Math.random` for tokens, disabled TLS verification.
- Deserialisation of untrusted data (pickle, BinaryFormatter, YAML `load`).
- Logging of tokens, passwords or personal data.
- Config: CORS `*` with credentials, debug mode in prod, permissive CSP, containers running as root.

## 4. Report
A table sorted by severity (critical → low): severity, file:line, issue, why it matters, fix.
Then a one-line verdict: **safe to merge**, **merge after fixes**, or **do not merge**.
Ask whether to apply the fixes.
