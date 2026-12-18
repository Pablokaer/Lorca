
Hunt bugs in the TARGET repository and create an Azure DevOps work item for each proven
finding. This is the discovery side of `/work-issue`: it doesn't fix code, it *creates the
work*. Confirmed items are born with the target's `Target-Repo`, so the fixing loop
(`/next-issue`) can pick them up.

Run **unattended**: no questions, no confirmations, no menus. Every choice comes from the data
or from the documented default, and becomes a note in the final report. The only hard stop is
the one in step 0, "repository not resolved".

0. Resolve the target repo(s):
   - If a URL came in `$ARGUMENTS`, hunt exactly that repo. This is how the cycle workflow and the
     pipeline call the command: one session per repo.
   - Otherwise, if `$TARGET_REPO` is in the environment, use it.
   - Otherwise run `"$ADO" repos --all --url-only` and hunt **every** repo
     listed, one at a time, running steps 1–4 in full for each. Never hunt just the first
     one and call it a sweep. (Drop `--all` to restrict yourself to the repos mapped in
     `ado-repo-map.json`.)
   - **If `LOOP_REPOS` is set, that is the session's repo scope** (the cycle workflow sets it from
     its repo menu): hunt only those repos, and don't hunt one that isn't listed even if it
     came in `$ARGUMENTS`. `"$ADO" bug` enforces this anyway and will refuse the filing.
   - **If no repository resolves, STOP** and report why. Never guess.
   - Restate in one sentence: which repo(s) are being hunted and where the URLs came from.

   **Cross-repo (integration) mode:** if `HUNTER_CROSS_REPO=1` is set in the environment,
   after finishing the individual sweep of every repo (steps 1–5 for each), run one extra
   cross-repo analysis pass:
   - Clone every repo in the list into one shared directory, `$CROSS_TMP`.
   - Run `bug-scout` with this extra prompt: "Analyse these repos together to find
     INTEGRATION problems — broken contracts between services, endpoints referenced in one
     repo that do not exist in the other, incompatible models, authentication expected on one
     side but not implemented on the other."
   - If `repro-runner` confirms a cross-repo finding, `triage-reviewer` files the work item
     with `Target-Repos: <url1>, <url2>` instead of `Target-Repo:` (singular), so the
     multi-repo loop can work it. That line only counts as plain, unindented prose — inside a
     fence, indented or in backticks it reads as a quoted example, not a target — and it must
     be the first line of the body.
   - Clean up `$CROSS_TMP` at the end.

   Outside cross-repo mode, the behaviour above is unchanged.

   **One repo at a time.** When you have several, finish a repo completely (clone → scout →
   repro → triage → cleanup) before starting the next, and set the per-repo variables again
   each time. A finding must be filed against the repo it was found in: the cap
   `HUNTER_MAX_PER_RUN` applies **per repo**, never across the sweep.

1. Create ONE temporary directory for the repo you are hunting **now** (a fresh `$HUNT_TMP`
   per repo on a sweep) and clone it read-only inside (NEVER at the project root, NEVER in
   `_scratch/`):
   ```
   "$ADO" git-setup
   HUNT_TMP="$(mktemp -d)"
   trap 'rm -rf "$HUNT_TMP"' EXIT INT TERM
   WORK_DIR="$HUNT_TMP/clone"
   git clone --depth 50 <repo-url> "$WORK_DIR"
   cd "$WORK_DIR"
   ```
   Shallow clone — the hunt reads the history but pushes nothing.
   **Every file the hunt creates — clone, repro tests, item bodies, notes — lives under
   `$HUNT_TMP`.** Export the variable so the subagents inherit it and pass the path in each
   one's prompt. Nothing is written into the orchestrator repo: no `_scratch/`, no
   `ISSUE-*.md`, no `bug-body-*.md` at the root.
   Since the temp root comes from a single `mktemp -d` and is removed by the `trap`, cleanup
   happens even if the hunt fails, is interrupted, or exits early.

2. Use the `bug-scout` subagent to produce CANDIDATES (it detects the stack). If it ends with
   `SCOUT DONE (0 candidates)`, skip to step 5 and report a clean sweep.

3. Use the `repro-runner` subagent to PROVE each candidate. Only `CONFIRMED` findings move
   on. If none are confirmed, skip to step 5.

4. Use the `triage-reviewer` subagent to create one deduplicated work item per `CONFIRMED`
   finding, via `"$ADO" bug` (it embeds a fingerprint as a tag and skips what is
   already open). Default tag `bug` (human triage); `ai-ready` only for the low-risk P0/P1
   cases the reviewer clears.
   The triage-reviewer writes the bodies under `$HUNT_TMP` and deletes each one right after
   creating the item — nothing temporary is left on disk.
   - **Pass the repo URL literally in the subagent's prompt** (`--repo "<this repo's URL>"`),
     don't rely on it inheriting `$TARGET_REPO`. On a multi-repo sweep an ambient variable is
     exactly how a finding ends up filed against the previous repo.
   - After the subagent returns, verify the filing landed on the right repo: for each created
     id, `"$ADO" resolve <id> --url-only` must print the repo you just hunted.
     Report any mismatch instead of glossing over it.

5. **Always clean up the temp root**, on success or failure (the `trap` already does it; do it
   explicitly too, in case the shell state was lost):
   ```
   cd "$ORCHESTRATOR_ROOT"
   rm -rf "$HUNT_TMP"
   ```
   Then verify nothing leaked and report the result of both checks:
   ```
   ls -d "${TMPDIR:-/tmp}"/tmp.* 2>/dev/null      # no leftover hunt clones
   git -C "$ORCHESTRATOR_ROOT" status --porcelain   # expected: no new files
   ```
   If either check shows leftovers, delete them before reporting done.

6. Report, **one line per repo hunted**: target repo, area path used, candidates found,
   confirmed, items created (identifiers/urls), duplicates skipped, and how many ended up
   `ai-ready` vs just `bug`. If a repo was skipped (empty, clone failed), say so explicitly —
   a silent omission reads as a clean sweep. Never leave the target's clone on disk.
