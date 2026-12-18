---
name: explain-codebase
description: Give a fast, accurate tour of an unfamiliar repository - purpose, architecture, entry points, how to run and test it, and where to make common changes. Use with /explain-codebase, "explain this repo", "onboard me".
---

# /explain-codebase — a tour you can act on

Optional argument: a folder or feature to focus on.

1. Read the README, the root manifests (package.json, pyproject, *.sln/*.csproj, go.mod, Cargo.toml, Dockerfile, docker-compose, CI config) and list the top two levels of folders.
2. Find the entry points (main files, server start-up, CLI commands, route registration) and follow one real request or command end to end.
3. Produce, concisely:
   - **What it is** (2–3 sentences).
   - **Architecture**: main modules and how data flows between them (a small ASCII diagram is welcome).
   - **Run / test / build**: the exact commands.
   - **Where to change things**: "to add an endpoint, …", "config lives in …", "tests live in …".
   - **Gotchas**: surprising conventions, generated code, env vars needed.
4. Cite files as `path:line` so the user can jump there. Do not guess: if something is unclear, say so.
