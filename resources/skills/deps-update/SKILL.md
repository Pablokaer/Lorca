---
name: deps-update
description: Check outdated and vulnerable dependencies, upgrade them safely in small batches, and run the checks after each batch. Use with /deps-update, "update the dependencies", "bump packages".
---

# /deps-update — safe dependency upgrades

Argument (optional): `patch`, `minor` (default) or `major`, or a package name.

1. List outdated packages with the stack's tool (`npm outdated`, `pip list --outdated`, `dotnet list package --outdated`, `cargo outdated`, `go list -u -m all`) and known vulnerabilities (`npm audit`, `pip-audit`, `dotnet list package --vulnerable`).
2. Plan batches: security fixes first, then patch, then minor. Majors one package at a time, reading its changelog / migration guide for breaking changes.
3. After each batch: install, build, lint, typecheck, test. If something breaks, fix it or roll that package back and note why.
4. Keep the lockfile updated; do not hand-edit it.
5. Report a table: package, from → to, type (security/patch/minor/major), status, notes.
