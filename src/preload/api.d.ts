import type {
  AgentRun,
  AppSettings,
  PhoneDevice,
  SecurityAction,
  SecuritySettings,
  AutopilotItem,
  CheckResult,
  DoctorResult,
  HistoryEntry,
  HistoryHit,
  LayoutState,
  PermissionRules,
  Schedule,
  SecretFinding,
  CandidateSummary,
  ChainProgress,
  FileEntry,
  InstallResult,
  Project,
  PullRequestInfo,
  RaceInfo,
  RepoStatus,
  SessionInfo,
  SessionStatus,
  Shortcut,
  SkillInfo,
  UpdateStatus,
  Usage,
  WorkItem,
  WorktreeInfo,
  Approval,
  ContextPin,
  Metrics,
  RunEvent,
  SearchHit,
  AgentProfile,
  McpServer,
  BlameLine
} from '../shared/types'

type Unsubscribe = () => void

export interface StartOptions {
  worktree?: 'new' | string
  name?: string
  initialLine?: string
  model?: string
  permissionMode?: 'default' | 'plan' | 'yolo'
  profileId?: string
}

export interface NewSkillInput {
  name: string
  description: string
  body: string
  scope: 'user' | 'project'
  projectId?: string
  shortcut?: { label: string; category: string; argsPrompt?: string }
  overwrite?: boolean
}

export interface PhoneInfo {
  running: boolean
  urls: string[]
  labels?: string[]
  qr: string | null
  error?: string
}

export type ReviewAction = 'explain' | 'bugs' | 'security' | 'tests' | 'simplify' | 'ask'

export interface PodApi {
  security: {
    get(): Promise<SecuritySettings>
    save(patch: Partial<SecuritySettings>): Promise<SecuritySettings>
    session(projectId: string): Promise<SessionInfo | null>
    run(projectId: string, actionId: string, opts: { target?: string; sessionId?: string }): Promise<SessionInfo>
    authorize(projectId: string, target: string): Promise<string[]>
    reports(projectId: string): Promise<{ name: string; path: string; mtimeMs: number }[]>
  }
  ui: {
    clipboardRead(): Promise<string>
    clipboardWrite(text: string): Promise<void>
    zoom(dir: 'in' | 'out' | 'reset'): Promise<number>
    devtools(): Promise<void>
    reportError(message: string, stack?: string): Promise<void>
    agentsAvailable(): Promise<Record<string, boolean>>
    securityStatus(): Promise<{ encryptionAvailable: boolean; hasObfuscatedSecret: boolean; secretCount: number; updatesSigned: boolean; packaged: boolean }>
    clearTokens(): Promise<boolean>
  }
  runs: {
    list(projectId?: string): Promise<AgentRun[]>
    diff(id: string, file: string): Promise<string>
    revert(id: string): Promise<AgentRun>
    commit(id: string, message: string): Promise<{ run: AgentRun; summary: string }>
    mark(id: string, reviewed: boolean): Promise<AgentRun>
    remove(id: string): Promise<void>
    /** Writes a Markdown report of the run via a save dialog; returns the path, or null if cancelled. */
    report(id: string): Promise<string | null>
    last(sessionId: string): Promise<AgentRun | null>
    reviewer(runId: string, action: ReviewAction, question?: string): Promise<SessionInfo>
    /** Sends the reviewer's latest answer to the agent that made the run. */
    sendAnswer(runId: string): Promise<string>
    onUpdate(cb: (run: AgentRun | null, removedId?: string) => void): Unsubscribe
  }
  checks: {
    all(): Promise<CheckResult[]>
    run(sessionId: string): Promise<CheckResult>
    detect(projectId: string): Promise<string | null>
    onUpdate(cb: (r: CheckResult) => void): Unsubscribe
  }
  review: { start(sessionId: string): Promise<SessionInfo> }
  permissions: {
    get(projectId: string): Promise<PermissionRules>
    set(projectId: string, rules: PermissionRules): Promise<PermissionRules>
    presets(): Promise<{ label: string; rules: string[] }[]>
  }
  autopilot: {
    items(projectId: string): Promise<AutopilotItem[]>
    tick(projectId: string): Promise<AutopilotItem[]>
    forget(projectId: string, itemId: string): Promise<void>
    onUpdate(cb: (projectId: string, items: AutopilotItem[]) => void): Unsubscribe
  }
  schedules: {
    run(id: string): Promise<string>
    save(list: Schedule[]): Promise<AppSettings>
  }
  history: {
    list(): Promise<HistoryEntry[]>
    read(id: string): Promise<string>
    search(q: string): Promise<HistoryHit[]>
    remove(ids: string[]): Promise<void>
  }
  diagnostics: {
    doctor(): Promise<DoctorResult[]>
    /** Copies the report to the clipboard and returns it. */
    copy(): Promise<string>
    openLogs(): Promise<void>
  }
  safety: {
    scanOutgoing(projectId: string, cwd: string): Promise<SecretFinding[]>
    installHook(projectId: string): Promise<string>
  }
  push: { test(): Promise<void> }
  files(projectId: string, root: string): Promise<string[]>
  applyBackground(): Promise<void>
  raceRank(raceId: string): Promise<string[]>
  projects: {
    list(): Promise<(Project & { missing: boolean })[]>
    openLocal(): Promise<Project | null>
    clone(url: string, parentDir: string): Promise<Project>
    remove(id: string): Promise<void>
    update(id: string, patch: Partial<Project>): Promise<Project | undefined>
    setTrust(id: string, trusted: boolean): Promise<Project | undefined>
    onChanged(cb: () => void): Unsubscribe
    detectRun(id: string, cwd?: string): Promise<string | null>
    onCloneProgress(cb: (line: string) => void): Unsubscribe
  }
  pickFolder(defaultPath?: string): Promise<string | null>
  settings: {
    get(): Promise<AppSettings>
    update(patch: Partial<AppSettings>): Promise<AppSettings>
    setAzurePat(token: string | null): Promise<AppSettings>
    testAzure(): Promise<string>
  }
  phone: {
    info(): Promise<PhoneInfo>
    rotate(): Promise<PhoneInfo>
    devices(): Promise<{ devices: PhoneDevice[]; pending: PhoneDevice[] }>
    approve(id: string): Promise<PhoneDevice[]>
    deny(id: string): Promise<PhoneDevice[]>
    forget(id: string): Promise<PhoneDevice[]>
    onPending(cb: (d: PhoneDevice) => void): Unsubscribe
  }
  sessions: {
    list(): Promise<{ info: SessionInfo; status?: SessionStatus; usage?: Usage }[]>
    usage(id: string): Promise<Usage | undefined>
    projectUsage(projectId: string): Promise<Usage>
    rename(id: string, title: string): Promise<SessionInfo>
    /** Hands this agent's changes and summary to a new agent; returns the new session. */
    handoff(fromId: string, toAgent: string, note?: string): Promise<SessionInfo>
    /** Runs the project's check/test command in the session's folder. */
    runTests(sessionId: string): Promise<CheckResult>
    onStatus(cb: (s: SessionStatus) => void): Unsubscribe
    onUsage(cb: (id: string, u: Usage) => void): Unsubscribe
    onAdded(cb: (s: SessionInfo) => void): Unsubscribe
    onRemoved(cb: (id: string) => void): Unsubscribe
    onUpdate(cb: (s: SessionInfo) => void): Unsubscribe
  }
  pty: {
    create(projectId: string, agent: string, opts?: StartOptions): Promise<SessionInfo>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    kill(id: string): Promise<void>
    /** Returns the exact line typed (or a routine summary). */
    runShortcut(id: string, shortcutId: string, args: string): Promise<string>
    sendText(id: string, text: string): Promise<void>
    tail(id: string): Promise<string>
    /** Saved scrollback for a session, shown when a tab reopens after a restart. */
    restoreBuffer(id: string): Promise<string>
    /** Restarts a stopped session in place (same tab), as a fresh shell in its folder. */
    revive(id: string): Promise<SessionInfo>
    onData(cb: (id: string, data: string) => void): Unsubscribe
    onExit(cb: (id: string, code: number) => void): Unsubscribe
    onFocusRequest(cb: (id: string) => void): Unsubscribe
  }
  layout: {
    get(): Promise<LayoutState>
    save(patch: LayoutState): void
  }
  app: {
    /** Confirm, then stop all agents and close every tab (unlike a background quit). */
    quitCompletely(): Promise<void>
  }
  pins: {
    list(projectId: string): Promise<ContextPin[]>
    add(projectId: string, label: string, text: string): Promise<ContextPin>
    remove(projectId: string, id: string): Promise<void>
    /** Sends the project's pinned context to a running agent. */
    inject(sessionId: string): Promise<boolean>
  }
  memory: {
    get(projectId: string): Promise<string>
    save(projectId: string, text: string): Promise<void>
  }
  search: {
    find(projectId: string, query: string, opts?: { regex?: boolean; caseSensitive?: boolean }): Promise<SearchHit[]>
    replace(
      projectId: string,
      query: string,
      replacement: string,
      files: string[],
      opts?: { regex?: boolean; caseSensitive?: boolean }
    ): Promise<{ files: number; replacements: number }>
  }
  metrics: { get(projectId?: string): Promise<Metrics> }
  runsTimeline: { events(runId: string): Promise<RunEvent[]> }
  supervisor: {
    /** Starts one agent per subtask, each in its own worktree, primed with that subtask. */
    start(projectId: string, tasks: string[], agentKey: string): Promise<SessionInfo[]>
  }
  ollama: { models(): Promise<string[]> }
  mcp: {
    get(projectId: string): Promise<McpServer[]>
    save(projectId: string, servers: McpServer[]): Promise<void>
  }
  blame(projectId: string, path: string): Promise<BlameLine[]>
  approvals: {
    list(): Promise<Approval[]>
    resolve(id: string, approve: boolean): Promise<void>
    onChanged(cb: (list: Approval[]) => void): Unsubscribe
  }
  chains: {
    cancel(sessionId: string): Promise<void>
    onProgress(cb: (p: ChainProgress) => void): Unsubscribe
  }
  run: {
    start(projectId: string, cwd: string): Promise<SessionInfo>
  }
  races: {
    start(projectId: string, prompt: string, agents: string[]): Promise<RaceInfo>
    list(projectId: string): Promise<RaceInfo[]>
    compare(raceId: string): Promise<CandidateSummary[]>
    diff(raceId: string, sessionId: string, file: string): Promise<string>
    pick(raceId: string, keepSessionId: string): Promise<void>
    forget(raceId: string): Promise<void>
  }
  worktrees: {
    list(projectId: string): Promise<WorktreeInfo[]>
    remove(projectId: string, path: string, force: boolean): Promise<void>
    merge(projectId: string, cwd: string, base: string): Promise<string>
  }
  git: {
    status(projectId: string, cwd: string): Promise<RepoStatus>
    diff(projectId: string, cwd: string, file: string, staged: boolean, untracked: boolean): Promise<string>
    stage(projectId: string, cwd: string, files: string[]): Promise<void>
    unstage(projectId: string, cwd: string, files: string[]): Promise<void>
    discard(projectId: string, cwd: string, files: { path: string; untracked: boolean }[]): Promise<void>
    commit(projectId: string, cwd: string, message: string): Promise<string>
    push(projectId: string, cwd: string, force?: boolean): Promise<string>
    ahead(projectId: string, cwd: string, base: string): Promise<string[]>
    pr(projectId: string, cwd: string, base: string, force?: boolean): Promise<{ url: string; created: boolean }>
  }
  forge: {
    workItems(projectId: string): Promise<{ source: 'azure' | 'github'; items: WorkItem[] }>
    startWorkItem(projectId: string, item: WorkItem, agent?: string): Promise<SessionInfo>
    review(projectId: string, cwd: string): Promise<PullRequestInfo | null>
  }
  fs: {
    list(projectId: string, dir: string): Promise<FileEntry[]>
    open(projectId: string, path: string): Promise<string>
    reveal(projectId: string, path: string): Promise<void>
    watch(projectId: string, root: string): Promise<void>
    read(projectId: string, path: string): Promise<{ content: string; mtimeMs: number }>
    write(projectId: string, path: string, content: string, expectedMtimeMs?: number): Promise<number>
    /** Called with the watched folder (project or worktree root) that changed. */
    onChanged(cb: (root: string) => void): Unsubscribe
  }
  skills: {
    list(projectId?: string): Promise<SkillInfo[]>
    bundled(): Promise<SkillInfo[]>
    install(names: string[] | 'all', overwrite: boolean): Promise<InstallResult>
    create(n: NewSkillInput): Promise<string>
  }
  shortcuts: {
    list(projectId?: string): Promise<Shortcut[]>
    editUserFile(): Promise<string>
  }
  updates: {
    status(): Promise<UpdateStatus>
    check(): Promise<UpdateStatus>
    install(): Promise<void>
    onStatus(cb: (s: UpdateStatus) => void): Unsubscribe
  }
  appInfo(): Promise<{ version: string; packaged: boolean; platform: string }>
  onToast(cb: (msg: string) => void): Unsubscribe
  openExternal(url: string): Promise<void>
  platform: string
}

declare global {
  interface Window {
    pod: PodApi
  }
}
