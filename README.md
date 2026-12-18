# Lorca

A desktop workspace for running coding agents (Claude Code, Codex, OpenCode, Gemini CLI, or a plain shell) side by side. Each agent can work on its own git branch; Lorca knows when an agent is working, waiting for you, or done; and a **shortcuts overlay** sends skills and multi-step routines straight into the agent's terminal.

```
┌──────────────┬─────────────────────────────────────────────────────┬──────────────────────────┐
│ Projects     │ [wt Claude · ado-42 $0.54] [race …]  New agent       │ Files Changes Work Review│
│  ● az-demo   │      Race  Compare  Run  Preview  Split  Shortcuts   │ #42 Export invoices  Start│
│    gh-demo   │ Claude needs your permission to use Bash             │ #43 Fix rounding     Start│
│              │ terminal(s) · diff · editor · compare │ app preview  │                          │
│ Clone / Open │                                                      │                          │
└──────────────┴─────────────────────────────────────────────────────┴──────────────────────────┘
```

## Features

### Agents
- **Several agents per project**, in tabs. Each tab is a real shell that starts the agent, so quitting the agent leaves you at a prompt.
- **Own branch per agent.** Choose "New branch in its own worktree" to start the agent on `pod/<name>` in a separate folder under `~/.pod/worktrees/`.
  - Closing such a tab asks whether to keep or remove the folder, and warns about uncommitted changes. The branch is never deleted.
- **Exact status from Claude Code hooks.** Lorca starts Claude Code with `--settings <hooks file>`, and its hooks report to Lorca over 127.0.0.1 with a secret token:
  - green while working, red when it needs your input (the agent's message appears in a bar), yellow when it finished while you were elsewhere;
  - a system notification when Lorca is in the background.

  Agents without hooks (Codex, …) are still tracked by guessing from their output.
- **Usage and cost per tab and per project.** Tokens are read from Claude Code's session logs. Cost is an estimate from the prices in Settings → Costs.
- **Agents survive a restart, on every system.** Closing the window leaves agents running in the background; Lorca warm-reattaches to them on next launch.
  - macOS and Linux: agents run in tmux on a private socket (`tmux -L pod`). Scroll with the mouse wheel; hold Shift (Option on macOS) to select text.
  - Windows (and anywhere without tmux): agents run in **Lorca's terminal host**, a small background process that holds the terminals and replays their screen when Lorca reconnects. It exits by itself 30 seconds after its last agent ends.
  - You can choose the backend in Settings → General.
- **The window reopens as you left it.** Terminal scrollback is kept on disk and restored on next launch (including output produced while Lorca was closed), along with the focused project, the active tab per project, and split panes.
- **Stopped tabs are not lost.** If something kills the agents while Lorca is closed (a reboot, a sign-out), the tabs still come back showing their saved scrollback with a new prompt. Press a key, or **Start a new shell**, to pick up in the same folder and re-run the agent.
- **Two ways to quit.** A normal quit (Cmd/Ctrl+Q, or the tray) leaves agents running in the background. **Quit Completely** (Cmd/Ctrl+Shift+Q, the tray, or Ctrl+P) asks first, then stops every agent and closes all tabs; your worktrees stay in place.
- **Split** shows two terminals side by side.
- **Agent profiles.** Presets (Settings → Profiles) that start an agent with a chosen model, permission posture (ask / plan-only / skip prompts) and worktree, plus an optional opening instruction. They appear in the command bar as "New agent: &lt;name&gt;". Model and permissions apply to Claude Code; the model shows on the tab.
- **Context handoff.** Hand an agent's work to another: "Hand off to &lt;agent&gt;" in the command bar starts a new agent in the same folder, primed with the previous agent's changed files and summary.

### Project context
- **Memory editor.** Edit the project's `CLAUDE.md` in-app (command bar → "Project memory and pinned context"); every Claude Code agent reads it automatically.
- **Pinned context.** Pin snippets (decisions, conventions) and send them into any running agent with one click.

### Search and metrics
- **Project-wide search and replace.** Command bar → "Search and replace across the project". Uses `git grep` (respecting `.gitignore`, including untracked files) with a plain-walk fallback; replace across all matched files.
- **Metrics dashboard.** Runs, outcomes (committed vs reverted), estimated cost and tokens, with breakdowns per day and per agent.
- **Run timeline.** Each recorded run keeps the tool calls the agent made (from hooks), for auditing what it did.

### Tests and approvals
- **Tests on demand.** Run the project's check/test command in an agent's folder from the command bar; the tab shows a pass/fail badge.
- **Approval queue.** When an agent asks for permission, Lorca shows an approval banner (and a phone/push notification) with Approve / Deny and a jump-to-agent.

### Accessibility
- **High-contrast theme** (Settings → General, or command bar) and visible focus outlines.

### Safety and review gates
- **Undo a run.** Every run snapshots the code before and after, so one click puts the changed files back exactly as they were (Code review → Undo run).
- **Merge gate.** Optionally block merging a worktree until the project's tests pass (Settings → Review &amp; limits).
- **Export a run report.** Save a Markdown report of a run (summary, changed files, tool-call timeline) to share in a PR or thread.

### Finding your way
- **Quick-open (Ctrl+Shift+P).** Fuzzy file finder across the project; Enter opens the file in the editor.
- **Activity feed.** A chronological view of recent runs and pending approvals, with a jump to review.

### Notifications
- **Slack / Discord webhooks.** Besides phone push, post agent-finished notifications to a Slack or Discord channel (Settings → Notifications).

### Robustness
- **Store backup.** The settings/state file is written atomically and keeps a last-good backup, recovered automatically if a write is ever corrupted.
- **Cross-platform CI.** Typecheck, unit tests and the end-to-end suite run on Linux, macOS and Windows.

### Orchestration and models
- **Supervisor fan-out.** "Split work across agents" takes one subtask per line and starts one agent per subtask, each in its own branch/worktree, primed with that subtask.
- **Plan mode.** "New planning agent" starts the default agent in Claude Code's plan mode; profiles can also default to plan or skip-prompts.
- **Local models (Ollama).** A built-in Ollama agent runs `ollama run <model>`; the model list comes from your local Ollama.
- **MCP servers per project.** Manage the MCP tools your agents can call (command bar → "MCP servers"); saved to the project's `.mcp.json`.

### Editor
- **Git blame.** Toggle Blame in the editor to see who last changed each line (author, date, commit) in the margin.
- **Opt-in IntelliSense.** TypeScript/JavaScript IntelliSense is off by default to keep the app light; turn it on in Settings → General and the heavier worker loads on demand (lazily), only when you open the editor.

### Sharing
- **Read-only web view.** The phone companion is a web app served over your LAN — open its link in any desktop browser too, and use read-only mode to let a teammate watch without typing.

### Security review
- **A dedicated Security session** per project: the **Security** button, **Ctrl+Shift+S**, or "Security review" in Ctrl+P.
- **Saved actions** run over the project; selecting one runs the whole thing in the security session:
  - **Dependencies** — known-vulnerable packages (npm/pip/dotnet/cargo/go/… audit, osv-scanner).
  - **Static code analysis** — injection, unsafe calls, path traversal, weak crypto and more (semgrep/bandit/gosec, plus a manual pass).
  - **Secrets** — keys and tokens in the working tree and history (gitleaks/trufflehog).
  - **Config & infrastructure** — Dockerfiles, CI, Kubernetes, Terraform (trivy/checkov/hadolint).
  - **Full security review** — runs every static check and writes one combined report. This is the one-click review.
  - **Dynamic scan** — a baseline, non-destructive scan of a *running* app (nikto / ZAP baseline / nuclei).
- **Reports** are written to the project's `security/` folder and listed in the Security screen; **Open** opens one.
- **Authorization for dynamic scans:** a dynamic scan needs a target and a confirmation that you own it or are authorized to test it (it defaults to your own localhost dev server). Lorca remembers confirmed targets per project. The scans are baseline and non-destructive, and the skill tells the agent to stop if the target is not clearly yours. Only run them against systems you are allowed to test.
- **Edit actions:** hide built-ins, delete your own, and **New action** builds a custom one from the skills you pick. Saved actions survive updates.
- The same actions are also in the Ctrl+K shortcuts, under "Security".

### Code review of every agent run
- **Every run is recorded.** A run is one task: from the message that starts it until the agent finishes. Lorca snapshots the folder before and after the run, as git trees kept under `refs/pod/runs/` (no commits, nothing pushed). For Claude Code, Lorca holds the agent for a moment when you send a message, so the "before" snapshot is complete.
- **Code review screen:** the **Code review** button, Ctrl+Shift+D, or the "review N" badge on a tab.
  - Runs list with the prompt, time and size of each run.
  - Changed files, with the diff shown as **Before | After** side by side or as a unified diff.
  - Click a line number to leave comments, then **Send comments to agent**.
  - **Run checks**, **Commit run** (commits only that run's files, under your git identity), **Undo run** (puts its files back as they were), and **Mark reviewed**.
- **Reviewer agent inside the review:** **Explain this run**, **Find bugs**, **Security**, **Missing tests**, **Simplify**, or your own question.
  - The reviewer opens in a panel under the diff, not as a tab, and never edits files.
  - **Send review to agent** passes its latest answer to the agent that made the run.
- **Explain what was done:**
  - **Ctrl+Shift+E**, or "Explain what the agent did" in Ctrl+P: opens the last run with a reviewer explaining it.
  - **Explain what you did** in the Ctrl+K shortcuts: asks the agent itself to explain its last run.
  - Both use the bundled `explain-run` skill.
- Settings → Review & limits: turn recording off, or have a reviewer explain every run automatically.

### Quality checks on the agents' work
- **Checks when an agent finishes.** Turn this on per project in Project settings (the gear next to the project). When an agent finishes with changes, Lorca runs the project's check command in that agent's folder and shows **checks ok / checks failed** on the tab.
  - The command is detected (`npm run lint && npm test`, `pytest`, `dotnet test`, `cargo test`, `go test`, `make test`) or set by you.
  - Click the badge for the output, and **Send failure to agent** to have the agent fix it.
- **Second-agent review.** The **Review** button (or automatic review, in Settings → Review & limits) starts a reviewer agent in the same folder with `/review-changes`. When it finishes, Lorca sends its review to the first agent and closes the reviewer.
- **Spending limits:** per agent (Settings) and per project (Project settings). Lorca warns at 80% and, at 100%, notifies you and optionally interrupts the agent. Shortcuts and routines are refused for that agent until you raise the limit.
- **Permission rules** (Project settings): choose which commands Claude Code may run without asking, with presets such as "run tests" or "read-only git". They are written to `.claude/settings.local.json`.

### Parallel work
- **Race:** give one task to several agents (up to 6). Each gets its own branch and receives the task once it is ready.
- **Compare:** shows each candidate's files and diffs side by side, and their check results. Candidates are ranked: checks passing first, then smaller changes. **Keep this one** removes the other candidates' worktrees (their branches stay).
- **Merge into base** (worktree tabs) merges the branch into the main checkout. It only runs if that checkout is on the base branch and clean, and aborts cleanly on conflicts.
- **Open PR** pushes the branch and opens a pull request:
  - GitHub through `gh`;
  - Azure DevOps through its REST API (cloud and on-premises Azure DevOps Server);
  - otherwise it opens the "new pull request" page in your browser.
- **Run and Preview:** starts the app with a detected or saved command (`npm run dev`, `pnpm dev`, `python manage.py runserver $PORT`, `dotnet watch run`, …) on a free port, and shows the first localhost address it prints in a preview pane.

### Your Azure DevOps and GitHub work
- **Work panel:**
  - Azure DevOps work items (a WIQL filter, `ai-ready` by default) or GitHub issues (`gh issue list`).
  - **Start** creates a branch, starts the default agent, and gives it the item. Claude Code receives `/aidd work-issue ADO-<id>`; other agents get a written brief.
- **Review panel:** review comments on the branch's pull request, with resolved ones hidden. Send one or all open comments to the agent, or open the file at the line.

### Autopilot and schedules
- **Autopilot** (Work panel, per project):
  - picks up ai-ready work items and runs up to N agents at once, each on its own branch;
  - notices when an agent opens its pull request;
  - sends new review comments back to the agent once it is free, and notifies you at each step.
- **Schedules** (Settings → Schedules): run any skill or routine at set times on chosen days, e.g. a nightly `/security-check`, optionally on a fresh branch. They run while Lorca is open. Turn on **keep running in the tray** so closing the window does not stop them, and **start at login** to have Lorca always running.

### Reviewing and editing
- **Changes panel:** branch and upstream status; diff, stage, unstage and discard per file or for all; commit (everything if nothing is staged); push.
- **Comments on diff lines:** click a line number in a diff, write what should change, then **Send to agent**. All comments go as one message with the file, line and code.
- **Built-in editor** (Monaco, the editor inside VS Code). Double-click a file to edit it; Ctrl/Cmd+S saves. Lorca refuses to save over changes the agent made in the meantime and offers to reload.
- **Files panel:** click a file to type `@path` into the agent; right-click to show it in your file manager.

### Finding things
- **Command bar** (Ctrl/Cmd+P): every action, project, terminal and file in one search.
- **Keyboard shortcuts:** Ctrl+1–9 switch tabs; Ctrl+Tab cycles tabs; Ctrl+Shift+T opens a new default agent; Ctrl+Shift+W closes a tab; Ctrl+Shift+H opens History.
- **History:** Lorca keeps a plain-text copy of everything each agent printed, plus its branch, duration and cost. Search across all past sessions and read any of them.

### Shortcuts, routines and skills
- **Ctrl+K** (⌘K on macOS) opens the shortcuts overlay on the active terminal. Search, use the arrow keys, and press Enter.
- **Routines** run several shortcuts in order, waiting for the agent to finish each step:
  - built in: "Review, secure, ship" and "Tests, then commit";
  - stop a routine from the bar above the terminal.
- **Skills (bottom left):**
  - installs the bundled skills into `~/.claude/skills`;
  - **New skill…** writes a SKILL.md (for all projects, or for one) and can add a button for it.
- Every skill in `~/.claude/skills`, `<project>/.claude/skills` and `.claude/commands` appears in the overlay automatically.

### Phone
- **Settings → Phone** serves a small page on your local network, off by default. Scan the QR code, and from your phone you can:
  - see each agent's state and cost, and read its latest output;
  - reply, press Enter, Esc or the arrow keys (for permission prompts), and run shortcuts.
- The page needs the pairing token in the QR code. **New pairing code** revokes old phones.
- **HTTPS** by default with a self-signed certificate (your phone shows a one-time "not private" warning to accept); traffic is then encrypted.
- **A new phone must be approved on the desktop** before it can do anything, even with the pairing code. Repeated wrong codes are locked out.
- **Read-only mode:** phones can watch but not type or run anything.
- Manage and block paired phones in Settings → Phone.
- **Away from home:** install Tailscale on the computer and the phone. Lorca then lists a Tailscale address (shown first) that works anywhere.
- **Push notifications** (Settings → Notifications) through ntfy, using the free app with ntfy.sh or your own server. Lorca pushes when an agent needs you or finishes, when checks fail, when a spending limit is reached, and when Autopilot opens a pull request.

### Safety
- **Secret check before pushing:** Lorca scans the commits a push would send. If it finds keys or tokens (AWS, GitHub, Slack, Stripe, Google, Anthropic, OpenAI, Azure storage, private keys), it stops and shows them, with **Push anyway** for false alarms.
- **Pre-push hook:** Project settings → Safety installs the same check as a git hook. It then also stops agents that push with git themselves; bypass it once with `POD_SKIP_SECRET_CHECK=1`.
- **Containers:** set a Docker image in Project settings and agents run inside it (macOS and Linux). The project is mounted at the same path and your Claude sign-in is shared. On Linux, hooks still reach Lorca through host networking; on macOS, status is guessed.

### Keyboard, clipboard and layout
- **Terminal keys are left to the terminal:** Ctrl+R (search history), Ctrl+W (delete word), Ctrl+C and the rest. On Windows and Linux Lorca has no menu bar, so no menu shortcut steals them; macOS keeps the standard Cmd menu.
- **Copy and paste in terminals:** Ctrl+Shift+C and Ctrl+Shift+V (Ctrl+V also pastes on Windows; ⌘C and ⌘V on macOS).
- **Ctrl+Shift+F** finds text in the terminal.
- **Zoom** with Ctrl + / Ctrl − / Ctrl 0.
- **Hide the side panels:** Ctrl+Shift+B (projects) and Ctrl+Shift+L (files and changes), or the arrows at the ends of the tab bar.
- **Double-click a tab** to rename it.
- **Agents whose command is not installed** are marked "not found", and clicking one says how to fix it.
- **Terminals** use GPU rendering when available and correct widths for the symbols agent interfaces draw.

### Reliability
- **Only one Lorca runs at a time:** opening it again brings the existing window forward.
- **If the window's interface crashes,** it reloads by itself and reconnects to the agents, which keep running. A bug in one screen shows a "Reload the window" message instead of a blank window.
- **Errors are written to the log file,** including errors in the window.

### Diagnostics and language
- **Settings → Diagnostics** checks git, your git identity, each agent's command, curl and the hook endpoint, gh, Azure DevOps, Docker, and which terminal backend is in use. **Copy diagnostics** puts a report (no secrets) and the last log lines on your clipboard.
- The log file is `pod.log` in Lorca's data folder; **Show log file** opens it.
- **Language:** English or Português (Brasil), or follow the system (Settings → General). Agent output is never translated.

### Updates and signing
- Installed builds check GitHub Releases and offer "Restart and update". Turn this off in Settings → Updates.
- `.github/workflows/release.yml` (on a `v*` tag) builds macOS (Apple silicon and Intel), Windows and Linux installers, signs and notarizes when the secrets below exist, and publishes the release.

| Secret | Used for |
|---|---|
| `MAC_CERT_P12_BASE64`, `MAC_CERT_PASSWORD` | Developer ID Application certificate (base64 .p12) |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | macOS notarization |
| `WIN_CERT_PFX_BASE64`, `WIN_CERT_PASSWORD` | Windows code signing (base64 .pfx) |

Without them the release is built unsigned, with a warning in the workflow log.

## Bundled skills

| Category | Skills |
|---|---|
| Routines | `ship`, `security-check`, `review-changes`, `explain-run`, `fix-tests`, `commit` |
| Security | `dep-audit`, `sast-scan`, `secret-scan`, `iac-scan`, `dynamic-scan` |
| Coding | `write-tests`, `debug`, `refactor`, `explain-codebase`, `pr-description`, `deps-update`, `update-docs` |
| Azure DevOps | `aidd`, `ado-ai-loop` |
| AIFMD rules (IQ repo) | `add-rule-qx`, `convert-rule-qx`, `audit-rule-qx`, `review-rule-qx`, `apply-qx-answers` |
| Other | `clipit`, `finperiti-brand` |

Commits made by Lorca or by the bundled skills use the git name and email you already have configured, with no co-author or attribution lines.

### Security of Lorca itself
Lorca runs agents that execute commands, so it can't be a sandbox — but it limits its own exposure:
- **Project trust:** a newly opened repository starts untrusted. Lorca does not load that repo's own shortcuts, commands or skills, and won't run Autopilot or scheduled routines for it, until you trust it from the banner at the top of the project. This stops a cloned repo from slipping in actions that run on your machine.
- **Phone companion:** HTTPS, per-device approval on the desktop, bad-code lockout, and a read-only mode (see above).
- **Stored tokens** (Azure, phone pairing, the phone's HTTPS certificate) are encrypted with the OS keychain; Settings → Security shows the status, can **refuse to store** tokens when no keychain is available, and can **forget all tokens** in one click.
- **Privacy lock:** optionally blur the window after idle (hides the screen; agents keep running — it is not a password).
- **Local listeners** bind to loopback (hook endpoint, terminal host socket, which is owner-only) except the phone server, which is opt-in.
- **Updates** are verified when the build is signed; Settings → Security says whether this build is signed.

## Run it

Requirements:
- Node 20+, git, and the agents you want on `PATH`.
- Optional: `tmux` (agents that survive restarts), `gh` (GitHub issues, PRs and reviews), `curl` (Claude Code hooks; built into macOS, Windows 10+ and most Linux systems).

`node-pty` is compiled during `npm install`. That needs:
- **Windows:** Visual Studio Build Tools ("Desktop development with C++") and Python 3.
- **macOS:** `xcode-select --install`.
- **Linux:** `build-essential` and `python3`.

```bash
npm install
npm run dev        # run with hot reload
npm run typecheck
npm test           # unit tests, real-git tests, local servers, secret hook
npm run build && npm run e2e   # drives the real app (on Linux: xvfb-run -a npm run e2e)
npm run dist       # installer for this OS in dist/
```

## Customising shortcuts

`~/.pod/shortcuts.json` (all projects) or `<project>/.pod/shortcuts.json` (one project). Entries with the same `id` replace the built-in ones.

```json
{
  "shortcuts": [
    { "id": "deploy-staging", "label": "Deploy to staging", "category": "Mine",
      "kind": "skill", "value": "deploy", "presetArgs": "staging" },
    { "id": "plan", "label": "Plan first", "category": "Mine", "kind": "prompt",
      "value": "Plan this before coding: {{args}}", "argsPrompt": "What should be built?" },
    { "id": "release", "label": "Test, review, ship", "category": "Mine", "kind": "chain",
      "value": "", "steps": ["fix-tests", "review-changes", "ship"] },
    { "id": "tests", "label": "npm test", "category": "Shell", "kind": "shell", "value": "npm test" }
  ]
}
```

- `kind`: `skill`, `prompt`, `shell` (for shell tabs), or `chain` (runs the `steps`, which are other shortcut ids, one after another).
- `presetArgs`: fixed arguments always passed to a skill.
- `argsPrompt`: asks for input, which is placed at `{{args}}` or added to the end.

## Layout

```
src/main            Electron main process
  index.ts          windows, IPC, sessions, races, run/preview
  pty.ts            node-pty + tmux sessions, output-based activity
  sessions.ts       session state (hooks or guesses), usage
  hookServer.ts     127.0.0.1 endpoint for Claude Code hooks
  chains.ts         routines
  git.ts            clone/status/diff/commit/push/worktrees/merge/compare
  forge.ts          GitHub (gh) and Azure DevOps (REST): work items, PRs, review comments
  phone.ts, phonePage.ts   LAN companion server and page
  updater.ts        electron-updater
  lib/              pure, unit-tested logic (skills, hooks, usage, remotes, git parsing, run detection)
src/preload         typed bridge (window.pod)
src/renderer        React UI (terminals, overlay, panels, diff/editor/compare views, settings)
resources           bundled skills and default shortcuts
tests               node:test suites (run with tsx)
```

**Security:**
- The UI has no Node access.
- File and git actions are limited to a project and its worktrees.
- The hook endpoint listens on 127.0.0.1 only and checks a random token stored with owner-only permissions in `~/.pod/`.
- The Azure DevOps token and the phone pairing token are encrypted with the OS keychain (Electron safeStorage).
- The app preview runs in a sandboxed iframe limited to localhost.

## Known limits

- **Tested on Linux only:** the `e2e` job in `.github/workflows/build.yml` runs a cross-platform end-to-end test on macOS, Windows and Linux; run it on GitHub to cover the other systems.
- **Some screens stay partly in English:** paragraphs with inline formatting and messages built from data may not be translated.
- **History records the terminal as text:** agents that redraw the screen (like Claude Code) leave repeated lines in it.
- **Autopilot and schedules only run while Lorca runs:** use the tray option and start at login.
- **Containers require an image you provide** with the agent CLIs and git installed.
- **Run snapshots without hooks:** for agents without hooks (Codex, …), the "before" snapshot is taken when the agent starts printing, so a very fast first edit can land in it. Claude Code waits for the snapshot.
- **Status for agents without hooks is a guess:** "done" means "printed for a while, then went quiet".
- **Costs are estimates** from the prices in Settings, not your bill.
- **Phone access is limited to your LAN** over plain HTTP; there is no relay for use away from home.
