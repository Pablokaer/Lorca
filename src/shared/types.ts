export interface Project {
  id: string
  name: string
  path: string
  /** Remote URL when the project was cloned from one. */
  origin?: string
  addedAt: number
  /** The user has approved running this repo's own actions and unattended automation. */
  trusted?: boolean
  /** Command that starts the app for preview (e.g. "npm run dev"). Detected when empty. */
  runCommand?: string
  /** Command that checks an agent's work (tests, lint). Detected when empty. */
  checkCommand?: string
  /** Run the check command automatically when an agent finishes with changes. */
  checksOnFinish?: boolean
  /** Spending limit for all open agents of this project, USD. 0 or empty: none. */
  budgetUsd?: number
  /** Docker image to run agents in (macOS/Linux). Empty: run on the machine. */
  containerImage?: string
  autopilot?: AutopilotConfig
}

export interface AutopilotConfig {
  enabled: boolean
  /** Agents working at the same time. */
  concurrency: number
  agent: string
  /** Minutes between checks for new work items and pull request comments. */
  intervalMin: number
}

export interface AutopilotItem {
  itemId: string
  title: string
  source: 'azure' | 'github'
  sessionId?: string
  branch?: string
  cwd?: string
  state: 'running' | 'pr' | 'stopped' | 'failed'
  prUrl?: string
  seenComments: string[]
  startedAt: number
  error?: string
}

export interface Schedule {
  id: string
  projectId: string
  label: string
  /** Local time, HH:MM. */
  time: string
  /** 0 = Sunday … 6 = Saturday. */
  days: number[]
  shortcutId: string
  agent: string
  /** Run on a fresh branch in its own worktree. */
  worktree: boolean
  enabled: boolean
  lastRun?: number
}

export interface CheckResult {
  sessionId: string
  cwd: string
  command: string
  state: 'running' | 'pass' | 'fail' | 'error'
  output: string
  startedAt: number
  durationMs?: number
}

export interface HistoryEntry {
  id: string
  projectId: string
  projectName: string
  title: string
  agent: string
  branch?: string
  cwd: string
  startedAt: number
  endedAt?: number
  usage?: Usage
}

export interface HistoryHit {
  sessionId: string
  lineNo: number
  text: string
}

export interface DoctorResult {
  name: string
  ok: boolean
  /** Not required: missing only disables a feature. */
  optional?: boolean
  detail: string
}

export interface SecretFinding {
  rule: string
  file?: string
  line?: number
  /** Matched text with the middle masked. */
  preview: string
  /** Strong patterns block pushes; weak ones only warn. */
  strong: boolean
}

export interface PermissionRules {
  allow: string[]
  deny: string[]
}

/** Kinds of terminal session a user can open. Keys of AppSettings.agents. */
export type AgentKind = string

export interface AgentDefinition {
  label: string
  /** Command typed into the shell after it starts. Empty = plain shell. */
  command: string
  /** How skills are invoked for this agent. */
  skillInvocation: 'slash' | 'prompt'
  /** "claude": Lorca adds --settings with hooks, so it knows exactly when the agent works, waits or stops. */
  hooks?: 'claude'
}

/** A reusable preset for starting an agent: which CLI, model and permission posture. */
export interface AgentProfile {
  id: string
  name: string
  /** Agent kind (key of AppSettings.agents). */
  agent: AgentKind
  /** Model id passed to the agent (Claude Code: --model). Empty = the agent's default. */
  model?: string
  /** Claude Code permission posture: normal, plan-only, or skip prompts. */
  permissionMode?: 'default' | 'plan' | 'yolo'
  /** Start this profile's agents in their own worktree. */
  worktree?: boolean
  /** An instruction typed to the agent right after it starts. */
  primer?: string
}

/** A pinned piece of context (a decision, a file path, a snippet) injected into agents. */
export interface ContextPin {
  id: string
  label: string
  text: string
}

/** An MCP server an agent can use, as stored in a project's .mcp.json. */
export interface McpServer {
  name: string
  command: string
  args?: string[]
  env?: Record<string, string>
}

/** One line's git blame: who last changed it and when. */
export interface BlameLine {
  line: number
  commit: string
  author: string
  time: number
  summary: string
}

/** One matching line from a project-wide search. */
export interface SearchHit {
  file: string
  line: number
  text: string
}

/** One tool call an agent made, captured from hooks for the run timeline. */
export interface RunEvent {
  at: number
  tool: string
  detail?: string
}

/** An agent is asking to do something that needs the user's say-so. */
export interface Approval {
  id: string
  sessionId: string
  title: string
  message: string
  at: number
}

/** Totals for the metrics dashboard, aggregated from runs, history and usage. */
export interface Metrics {
  runs: number
  committed: number
  reverted: number
  costUsd: number
  inputTokens: number
  outputTokens: number
  byDay: { day: string; runs: number; costUsd: number }[]
  byAgent: { agent: string; runs: number; costUsd: number }[]
}

export interface PriceRate {
  /** USD per million input tokens. Cache writes cost 1.25x, cache reads 0.1x of this. */
  input: number
  /** USD per million output tokens. */
  output: number
}

export interface AzureSettings {
  /** e.g. https://dev.azure.com/my-org */
  orgUrl: string
  project: string
  /** WIQL WHERE clause for the work items panel. */
  query: string
  /** True when a PAT is saved (the token itself never leaves the main process). */
  hasToken: boolean
}

export interface PhoneSettings {
  enabled: boolean
  port: number
  /** Serve over HTTPS with a self-signed certificate (recommended on shared networks). */
  https: boolean
  /** The phone can watch but not type or run anything. */
  readOnly: boolean
  /** A new phone must be approved on the desktop before it can do anything. */
  requireApproval: boolean
}

export interface PhoneDevice {
  id: string
  name: string
  ip: string
  approved: boolean
  firstSeen: number
  lastSeen: number
}

export interface AppSettings {
  /** Default parent folder for new clones. */
  cloneDir: string
  agents: Record<AgentKind, AgentDefinition>
  defaultAgent: AgentKind
  /** Show an OS notification when an agent goes quiet while the window is in the background. */
  notifyWhenDone: boolean
  /** Create new agents in their own git worktree by default. */
  worktreeByDefault: boolean
  /** Keep agents running in tmux when Lorca closes, and reattach on next start (macOS/Linux). */
  persistentSessions: boolean
  /** Price per model family, matched against the model id (e.g. "opus", "sonnet", "haiku"). */
  prices: Record<string, PriceRate>
  azure: AzureSettings
  phone: PhoneSettings
  /** Check GitHub Releases for new versions (packaged builds only). */
  autoUpdate: boolean
  /** Where agents run so they survive Lorca restarts. auto: tmux on macOS/Linux, Lorca's own host on Windows. */
  terminalBackend: 'auto' | 'tmux' | 'host' | 'none'
  /** A second agent reviews an agent's changes when it finishes. */
  autoReview: { enabled: boolean; agent: string; maxRounds: number }
  /** Per-agent spending limit, USD (0: none), and what to do when it is reached. */
  budget: { perSessionUsd: number; action: 'warn' | 'interrupt' }
  /** Push notifications through ntfy (phone app or desktop). */
  push: { enabled: boolean; server: string; topic: string }
  schedules: Schedule[]
  language: 'auto' | 'en' | 'pt-BR'
  startAtLogin: boolean
  /** Keep Lorca (agents, schedules, autopilot) running in the tray when the window closes. */
  keepInBackground: boolean
  /** Code review of every agent run. */
  runReview: { record: boolean; autoExplain: boolean }
  security: SecuritySettings
  /** Agent commands are wrapped with this to run in containers. */
  dockerCommand: string
  /** Blur the window after this many minutes idle (0 = never). Hides content from view. */
  lockAfterMin: number
  /** Refuse to store tokens when the OS keychain is unavailable (no base64 fallback). */
  requireSecretEncryption: boolean
  /** Reusable agent presets (model, permissions, worktree). */
  profiles: AgentProfile[]
  /** Visual theme. 'high-contrast' boosts contrast for accessibility. */
  theme: 'dark' | 'high-contrast'
  /** Block a worktree merge when the project's check/test command fails. */
  gateMerge: boolean
  /** Load Monaco's TypeScript/JavaScript IntelliSense (heavier) when the editor opens. */
  editorIntelliSense: boolean
  /** Optional webhook URLs for agent-finished notifications. */
  slackWebhook?: string
  discordWebhook?: string
}

export type SessionState = 'starting' | 'working' | 'waiting' | 'done' | 'idle' | 'exited'

export interface SessionStatus {
  id: string
  state: SessionState
  /** Notification text from the agent, e.g. "Claude needs your permission to use Bash". */
  message?: string
  /** True when the state came from agent hooks, not from guessing on output. */
  exact: boolean
  at: number
}

export interface Usage {
  inputTokens: number
  outputTokens: number
  cacheWriteTokens: number
  cacheReadTokens: number
  /** Estimated from AppSettings.prices; undefined when the model has no price. */
  costUsd?: number
  model?: string
  turns: number
}

export interface WorktreeInfo {
  path: string
  branch: string
  /** Branch the worktree was created from. */
  base: string
}

export interface SessionInfo {
  id: string
  projectId: string
  agent: AgentKind
  title: string
  /** Folder the terminal runs in: the project, or a worktree of it. */
  cwd: string
  worktree?: WorktreeInfo
  /** Model the agent was started with (shown on the tab); undefined = the agent's default. */
  model?: string
  /** Profile this session was started from, if any. */
  profileId?: string
  /** Last on-demand test run for this session's folder. */
  testStatus?: 'pass' | 'fail' | 'running'
  /** 'run' sessions start the project's dev server. */
  kind: 'agent' | 'run' | 'security'
  startedAt: number
  /** Survives Lorca restarts (runs inside tmux or Lorca's terminal host). */
  persistent: boolean
  backend?: 'tmux' | 'host'
  /** Agent reports exact state through hooks. */
  hooks: boolean
  raceId?: string
  /** First localhost URL printed by a run session. */
  previewUrl?: string
  /** Reviewer sessions: the session whose work they review. */
  reviewOf?: string
  /** Reviewer shown inside the code review screen for this run (not as a tab). */
  inReview?: string
  /** Runs inside a container. */
  container?: boolean
  /** Set when the spending limit stopped this agent. */
  overBudget?: boolean
  /**
   * The process is gone (e.g. a reboot killed the daemon) but the tab is kept with its
   * saved scrollback, as Orca does. Typing or "Start a new shell" revives it in place.
   */
  stopped?: boolean
}

/** Focused project, active tab per project and split panes - restored on next launch. */
export interface LayoutState {
  selectedProjectId?: string | null
  activeSession?: Record<string, string | undefined>
  split?: Record<string, { left: string; right: string } | undefined>
}

export interface RaceInfo {
  id: string
  projectId: string
  prompt: string
  sessionIds: string[]
  /** Kept with the race so candidates can be compared after their terminals close. */
  candidates: { sessionId: string; title: string; branch: string; path: string; base: string }[]
  createdAt: number
}

export interface CandidateSummary {
  sessionId: string
  title: string
  branch: string
  path: string
  files: { path: string; added: number; removed: number; status: string }[]
  commits: string[]
  added: number
  removed: number
}

export interface WorkItem {
  id: string
  title: string
  state: string
  type: string
  url: string
  assignedTo?: string
  tags: string[]
  source: 'azure' | 'github'
}

export interface ReviewComment {
  id: string
  author: string
  body: string
  path?: string
  line?: number
  url?: string
  resolved: boolean
  createdAt: string
}

export interface PullRequestInfo {
  number: number
  title: string
  url: string
  state: string
  source: 'azure' | 'github'
  comments: ReviewComment[]
}

export type RemoteHost = 'github' | 'azure' | 'gitlab' | 'other'

export interface ChangedFile {
  path: string
  /** Two-letter porcelain status, e.g. " M", "M ", "??", "A ", " D", "R ". */
  status: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
  /** Original path for renames. */
  from?: string
}

export interface RepoStatus {
  isRepo: boolean
  branch: string
  upstream?: string
  ahead: number
  behind: number
  files: ChangedFile[]
}

export interface FileEntry {
  name: string
  path: string
  isDir: boolean
}

export type SkillSource = 'bundled' | 'user' | 'project' | 'command'

export interface SkillInfo {
  name: string
  description: string
  source: SkillSource
  /** Absolute path to SKILL.md (or the command .md file). */
  file: string
  /** Bundled skills only: true when a skill with the same name is already in ~/.claude/skills. */
  installed?: boolean
}

export interface Shortcut {
  id: string
  label: string
  description?: string
  category: string
  /**
   * skill:  invoke a skill by name (slash command for Claude Code, prompt for other agents)
   * prompt: send free text to the agent
   * shell:  send a shell command (useful in plain shell sessions)
   */
  kind: 'skill' | 'prompt' | 'shell' | 'chain'
  /** Skill name, prompt text, or shell command. May contain {{args}}. */
  value: string
  /** Skill shortcuts only: fixed arguments always passed before the user's input. */
  presetArgs?: string
  /** When set, the overlay asks for input and substitutes it for {{args}}. */
  argsPrompt?: string
  /** Chain shortcuts: ids of shortcuts run one after another, each waiting for the agent to finish. */
  steps?: string[]
}

export interface ChainProgress {
  sessionId: string
  chainId: string
  label: string
  step: number
  total: number
  stepLabel: string
  state: 'running' | 'done' | 'failed' | 'cancelled'
  error?: string
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'none' | 'error' | 'disabled'
  version?: string
  error?: string
}

export interface InstallResult {
  installed: string[]
  skipped: string[]
  target: string
}

/** One agent run: from the message that started it until the agent finished. */
export interface AgentRun {
  id: string
  sessionId: string
  projectId: string
  sessionTitle: string
  cwd: string
  /** What the agent was asked, when known (Claude Code hooks). */
  prompt?: string
  /** Git tree ids of the folder before and after the run (kept under refs/pod/runs/<id>/). */
  before: string
  after?: string
  startedAt: number
  endedAt?: number
  files: { path: string; status: string; added: number; removed: number }[]
  reviewed: boolean
  /** What happened to the run after review. */
  outcome?: 'committed' | 'reverted'
  /** Tool calls the agent made during the run (from hooks), for the timeline. */
  events?: RunEvent[]
}

/** One step of a saved security action: a skill, a free prompt, or a shell command. */
export interface SecurityStep {
  label: string
  skill?: string
  prompt?: string
  shell?: string
}

/** A saved security action. Selecting one runs all its steps in order on the project. */
export interface SecurityAction {
  id: string
  label: string
  description: string
  /** static: reads the project's code/deps/config. dynamic: probes a running target. */
  kind: 'static' | 'dynamic'
  steps: SecurityStep[]
  /** Built-in actions cannot be deleted, only hidden; the user's own can be edited. */
  builtin?: boolean
  hidden?: boolean
}

export interface SecuritySettings {
  actions: SecurityAction[]
  /** Which agent runs security actions (should have hooks, e.g. Claude Code). */
  agent: string
  /** Targets the user confirmed they are authorized to test, per project id. */
  authorizedTargets: Record<string, string[]>
  /** Where reports are written, relative to the project. */
  reportDir: string
}
