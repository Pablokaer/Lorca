---
name: dep-audit
description: Scan the project's dependencies for known vulnerabilities using the right tool for the stack, and report them by severity with the fixed version. Use with /dep-audit or "check dependencies for vulnerabilities".
---

# /dep-audit — vulnerable dependencies

Scope: this project's dependency manifests and lockfiles. Read-only; do not upgrade anything unless asked.

1. Detect the stack and run whatever is installed, in the project folder:
   - Node: `npm audit --omit=dev` (or `pnpm audit` / `yarn npm audit`); also `osv-scanner -r .` if present.
   - Python: `pip-audit` or `uv pip audit`; `safety check` as a fallback.
   - .NET: `dotnet list package --vulnerable --include-transitive`.
   - Rust: `cargo audit`. Go: `govulncheck ./...`. Ruby: `bundle audit`. PHP: `composer audit`.
   - If none of the stack's tools are installed, say so and, if `osv-scanner` is available, run it against the lockfiles.
2. Keep only high and critical unless the user asked for all. For each: package, installed version, the advisory id, and the version that fixes it.
3. Report a table sorted by severity, then one line: how many are fixable by upgrading and the single command that would do most of it. Do not run the upgrade.
