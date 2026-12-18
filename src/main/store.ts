import { app, safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AgentRun, AppSettings, AutopilotItem, ContextPin, HistoryEntry, LayoutState, PhoneDevice, Project, RaceInfo, SecuritySettings, SessionInfo } from '@shared/types'
import { DEFAULT_SECURITY_ACTIONS } from './lib/securityActions'

interface StoreData {
  projects: Project[]
  settings: AppSettings
  /** Persistent (tmux) sessions to reattach on the next start. */
  sessions: SessionInfo[]
  races: RaceInfo[]
  /** Encrypted with the OS keychain via safeStorage, base64. */
  secrets: Record<string, string>
  /** Autopilot progress per project. */
  autopilot: Record<string, AutopilotItem[]>
  history: HistoryEntry[]
  runs: AgentRun[]
  phoneDevices: PhoneDevice[]
  /** Focused project, active tab and split panes, so the window reopens as it was left. */
  layout: LayoutState
  /** Pinned context snippets per project, injected into agents on request. */
  pins: Record<string, ContextPin[]>
}

export const DEFAULT_SETTINGS: AppSettings = {
  cloneDir: join(homedir(), 'Projects'),
  defaultAgent: 'claude',
  notifyWhenDone: true,
  worktreeByDefault: false,
  persistentSessions: true,
  autoUpdate: true,
  agents: {
    claude: { label: 'Claude Code', command: 'claude', skillInvocation: 'slash', hooks: 'claude' },
    codex: { label: 'Codex', command: 'codex', skillInvocation: 'prompt' },
    opencode: { label: 'OpenCode', command: 'opencode', skillInvocation: 'prompt' },
    gemini: { label: 'Gemini CLI', command: 'gemini', skillInvocation: 'prompt' },
    ollama: { label: 'Ollama (local)', command: 'ollama run', skillInvocation: 'prompt' },
    shell: { label: 'Shell', command: '', skillInvocation: 'prompt' }
  },
  // Estimates only, USD per million tokens. Edit in Settings when prices change.
  prices: {
    opus: { input: 5, output: 25 },
    sonnet: { input: 3, output: 15 },
    haiku: { input: 1, output: 5 }
  },
  azure: {
    orgUrl: '',
    project: '',
    query: "[System.Tags] CONTAINS 'ai-ready' AND [System.State] <> 'Closed' AND [System.State] <> 'Done' AND [System.State] <> 'Removed'",
    hasToken: false
  },
  phone: { enabled: false, port: 7357, https: true, readOnly: false, requireApproval: true },
  terminalBackend: 'auto',
  autoReview: { enabled: false, agent: 'claude', maxRounds: 1 },
  budget: { perSessionUsd: 0, action: 'warn' },
  push: { enabled: false, server: 'https://ntfy.sh', topic: '' },
  schedules: [],
  language: 'auto',
  startAtLogin: false,
  keepInBackground: false,
  dockerCommand: 'docker',
  lockAfterMin: 0,
  requireSecretEncryption: false,
  runReview: { record: true, autoExplain: false },
  security: { actions: DEFAULT_SECURITY_ACTIONS, agent: 'claude', authorizedTargets: {}, reportDir: 'security' },
  profiles: [],
  theme: 'dark',
  gateMerge: false,
  editorIntelliSense: false
}

/** Keeps built-in security actions current while preserving the user's additions, edits and hidden flags. */
function mergeSecurity(saved?: Partial<SecuritySettings>): SecuritySettings {
  const base = { ...DEFAULT_SETTINGS.security, ...saved }
  const savedActions = saved?.actions ?? []
  const byId = new Map(savedActions.map((a) => [a.id, a]))
  const builtins = DEFAULT_SECURITY_ACTIONS.map((b) => {
    const prev = byId.get(b.id)
    // Keep the built-in's steps current, but honour the user's hidden toggle.
    return prev ? { ...b, hidden: prev.hidden } : b
  })
  const custom = savedActions.filter((a) => !a.builtin && !DEFAULT_SECURITY_ACTIONS.some((b) => b.id === a.id))
  return { ...base, actions: [...builtins, ...custom], authorizedTargets: base.authorizedTargets ?? {} }
}

function cleanSecurity(sec: Partial<SecuritySettings>): SecuritySettings {
  const cur = load().settings.security
  return {
    agent: typeof sec.agent === 'string' ? sec.agent : cur.agent,
    reportDir: typeof sec.reportDir === 'string' && sec.reportDir.trim() ? sec.reportDir.trim() : cur.reportDir,
    actions: Array.isArray(sec.actions) ? sec.actions : cur.actions,
    authorizedTargets: sec.authorizedTargets && typeof sec.authorizedTargets === 'object' ? sec.authorizedTargets : cur.authorizedTargets
  }
}

function storeFile(): string {
  return join(app.getPath('userData'), 'pod-store.json')
}

let cache: StoreData | null = null

function load(): StoreData {
  if (cache) return cache
  const file = storeFile()
  let data: Partial<StoreData> = {}
  if (existsSync(file)) {
    try {
      data = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      // A corrupt store should not stop the app; keep a copy and try the last good backup.
      renameSync(file, `${file}.corrupt-${Date.now()}`)
      const bak = `${file}.bak`
      if (existsSync(bak)) {
        try {
          data = JSON.parse(readFileSync(bak, 'utf8'))
        } catch {
          /* backup also unreadable: start fresh */
        }
      }
    }
  }
  const saved: Partial<AppSettings> = data.settings ?? {}
  cache = {
    projects: data.projects ?? [],
    sessions: data.sessions ?? [],
    races: data.races ?? [],
    secrets: data.secrets ?? {},
    autopilot: data.autopilot ?? {},
    history: data.history ?? [],
    runs: data.runs ?? [],
    phoneDevices: data.phoneDevices ?? [],
    layout: data.layout ?? {},
    pins: data.pins ?? {},
    settings: {
      ...DEFAULT_SETTINGS,
      ...saved,
      // Saved agents replace the defaults, so agents the user deleted stay deleted.
      agents: saved.agents && Object.keys(saved.agents).length ? saved.agents : DEFAULT_SETTINGS.agents,
      prices: saved.prices && Object.keys(saved.prices).length ? saved.prices : DEFAULT_SETTINGS.prices,
      azure: { ...DEFAULT_SETTINGS.azure, ...saved.azure },
      phone: { ...DEFAULT_SETTINGS.phone, ...saved.phone },
      lockAfterMin: typeof saved.lockAfterMin === 'number' ? saved.lockAfterMin : DEFAULT_SETTINGS.lockAfterMin,
      requireSecretEncryption: !!saved.requireSecretEncryption,
      autoReview: { ...DEFAULT_SETTINGS.autoReview, ...saved.autoReview },
      budget: { ...DEFAULT_SETTINGS.budget, ...saved.budget },
      push: { ...DEFAULT_SETTINGS.push, ...saved.push },
      schedules: saved.schedules ?? [],
      runReview: { ...DEFAULT_SETTINGS.runReview, ...saved.runReview },
      security: mergeSecurity(saved.security)
    }
  }
  cache.settings.azure.hasToken = !!cache.secrets.azurePat
  // Older stores: Claude Code agents saved before hooks existed get them now.
  for (const agent of Object.values(cache.settings.agents)) {
    if (agent.hooks === undefined && /^claude(\s|$)/.test(agent.command)) agent.hooks = 'claude'
  }
  return cache
}

function save(): void {
  const file = storeFile()
  mkdirSync(dirname(file), { recursive: true })
  // Keep the last good copy as a backup before overwriting, so a bad write is recoverable.
  if (existsSync(file)) {
    try {
      copyFileSync(file, `${file}.bak`)
    } catch {
      /* backup is best-effort */
    }
  }
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(load(), null, 2))
  renameSync(tmp, file)
}

export const store = {
  projects(): Project[] {
    return load().projects
  },
  addProject(p: Project): void {
    const data = load()
    data.projects = [...data.projects.filter((x) => x.path !== p.path), p]
    save()
  },
  updateProject(id: string, patch: Partial<Project>): Project | undefined {
    const data = load()
    const p = data.projects.find((x) => x.id === id)
    if (!p) return undefined
    if (typeof patch.trusted === 'boolean') p.trusted = patch.trusted
    for (const k of ['runCommand', 'checkCommand', 'containerImage'] as const)
      if (typeof patch[k] === 'string') p[k] = (patch[k] as string).trim() || undefined
    if (typeof patch.checksOnFinish === 'boolean') p.checksOnFinish = patch.checksOnFinish
    if (patch.budgetUsd !== undefined) p.budgetUsd = Math.max(0, Number(patch.budgetUsd) || 0) || undefined
    if (patch.autopilot) {
      const a = patch.autopilot
      p.autopilot = {
        enabled: !!a.enabled,
        concurrency: Math.min(4, Math.max(1, Math.round(Number(a.concurrency) || 1))),
        agent: String(a.agent || 'claude'),
        intervalMin: Math.min(240, Math.max(1, Math.round(Number(a.intervalMin) || 10)))
      }
    }
    save()
    return p
  },
  removeProject(id: string): void {
    const data = load()
    data.projects = data.projects.filter((p) => p.id !== id)
    data.sessions = data.sessions.filter((s) => s.projectId !== id)
    data.races = data.races.filter((r) => r.projectId !== id)
    save()
  },
  findProject(id: string): Project | undefined {
    return load().projects.find((p) => p.id === id)
  },
  settings(): AppSettings {
    return load().settings
  },
  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const data = load()
    const cur = data.settings
    const next: AppSettings = { ...cur }
    if (typeof patch.cloneDir === 'string' && patch.cloneDir.trim()) next.cloneDir = patch.cloneDir.trim()
    if (patch.agents && typeof patch.agents === 'object' && Object.keys(patch.agents).length) next.agents = patch.agents
    if (typeof patch.defaultAgent === 'string') next.defaultAgent = patch.defaultAgent
    for (const k of ['notifyWhenDone', 'worktreeByDefault', 'persistentSessions', 'autoUpdate', 'startAtLogin', 'keepInBackground'] as const)
      if (typeof patch[k] === 'boolean') next[k] = patch[k] as boolean
    if (patch.terminalBackend && ['auto', 'tmux', 'host', 'none'].includes(patch.terminalBackend)) next.terminalBackend = patch.terminalBackend
    if (patch.language && ['auto', 'en', 'pt-BR'].includes(patch.language)) next.language = patch.language
    if (typeof patch.dockerCommand === 'string' && patch.dockerCommand.trim()) next.dockerCommand = patch.dockerCommand.trim()
    if (typeof patch.lockAfterMin === 'number') next.lockAfterMin = Math.max(0, Math.min(240, Math.round(patch.lockAfterMin)))
    if (typeof patch.requireSecretEncryption === 'boolean') next.requireSecretEncryption = patch.requireSecretEncryption
    if (patch.autoReview)
      next.autoReview = {
        enabled: !!patch.autoReview.enabled,
        agent: String(patch.autoReview.agent || cur.autoReview.agent),
        maxRounds: Math.min(5, Math.max(1, Math.round(Number(patch.autoReview.maxRounds) || 1)))
      }
    if (patch.budget)
      next.budget = {
        perSessionUsd: Math.max(0, Number(patch.budget.perSessionUsd) || 0),
        action: patch.budget.action === 'interrupt' ? 'interrupt' : 'warn'
      }
    if (patch.push)
      next.push = {
        enabled: !!patch.push.enabled,
        server: (String(patch.push.server || 'https://ntfy.sh').trim() || 'https://ntfy.sh').replace(/\/+$/, ''),
        topic: String(patch.push.topic ?? '').trim()
      }
    if (Array.isArray(patch.schedules)) next.schedules = patch.schedules
    if (Array.isArray(patch.profiles))
      next.profiles = patch.profiles.map((p) => ({
        id: String(p.id || randomUUID()),
        name: String(p.name || 'Profile').slice(0, 60),
        agent: String(p.agent || cur.defaultAgent),
        model: p.model ? String(p.model).slice(0, 60) : undefined,
        permissionMode: ['default', 'plan', 'yolo'].includes(p.permissionMode as string) ? p.permissionMode : undefined,
        worktree: !!p.worktree,
        primer: p.primer ? String(p.primer).slice(0, 2000) : undefined
      }))
    if (patch.theme === 'dark' || patch.theme === 'high-contrast') next.theme = patch.theme
    if (typeof patch.gateMerge === 'boolean') next.gateMerge = patch.gateMerge
    if (typeof patch.editorIntelliSense === 'boolean') next.editorIntelliSense = patch.editorIntelliSense
    if (typeof patch.slackWebhook === 'string') next.slackWebhook = patch.slackWebhook.slice(0, 500) || undefined
    if (typeof patch.discordWebhook === 'string') next.discordWebhook = patch.discordWebhook.slice(0, 500) || undefined
    if (patch.runReview) next.runReview = { record: !!patch.runReview.record, autoExplain: !!patch.runReview.autoExplain }
    if (patch.security) next.security = cleanSecurity(patch.security)
    if (patch.prices && typeof patch.prices === 'object') next.prices = patch.prices
    if (patch.azure) {
      const { orgUrl, project, query } = patch.azure
      next.azure = {
        orgUrl: typeof orgUrl === 'string' ? orgUrl.trim().replace(/\/+$/, '') : cur.azure.orgUrl,
        project: typeof project === 'string' ? project.trim() : cur.azure.project,
        query: typeof query === 'string' && query.trim() ? query.trim() : cur.azure.query,
        hasToken: !!data.secrets.azurePat
      }
    }
    if (patch.phone) {
      const port = Number(patch.phone.port)
      next.phone = {
        enabled: typeof patch.phone.enabled === 'boolean' ? patch.phone.enabled : cur.phone.enabled,
        port: Number.isInteger(port) && port > 1023 && port < 65536 ? port : cur.phone.port,
        https: typeof patch.phone.https === 'boolean' ? patch.phone.https : cur.phone.https,
        readOnly: typeof patch.phone.readOnly === 'boolean' ? patch.phone.readOnly : cur.phone.readOnly,
        requireApproval: typeof patch.phone.requireApproval === 'boolean' ? patch.phone.requireApproval : cur.phone.requireApproval
      }
    }
    data.settings = next
    save()
    return next
  },

  // ---- persistent sessions ----
  savedSessions(): SessionInfo[] {
    return load().sessions
  },
  saveSession(s: SessionInfo): void {
    const data = load()
    data.sessions = [...data.sessions.filter((x) => x.id !== s.id), s]
    save()
  },
  forgetSession(id: string): void {
    const data = load()
    if (!data.sessions.some((s) => s.id === id)) return
    data.sessions = data.sessions.filter((s) => s.id !== id)
    save()
  },

  // ---- layout ----
  layout(): LayoutState {
    return load().layout
  },
  saveLayout(patch: LayoutState): void {
    const data = load()
    data.layout = { ...data.layout, ...patch }
    save()
  },

  // ---- context pins ----
  pins(projectId: string): ContextPin[] {
    return load().pins[projectId] ?? []
  },
  addPin(projectId: string, label: string, text: string): ContextPin {
    const data = load()
    const pin: ContextPin = { id: randomUUID(), label: label.slice(0, 80) || 'Note', text: text.slice(0, 8000) }
    data.pins[projectId] = [...(data.pins[projectId] ?? []), pin]
    save()
    return pin
  },
  removePin(projectId: string, id: string): void {
    const data = load()
    const list = data.pins[projectId]
    if (!list) return
    data.pins[projectId] = list.filter((p) => p.id !== id)
    save()
  },

  // ---- races ----
  races(): RaceInfo[] {
    return load().races
  },
  saveRace(r: RaceInfo): void {
    const data = load()
    data.races = [...data.races.filter((x) => x.id !== r.id), r]
    save()
  },
  removeRace(id: string): void {
    const data = load()
    data.races = data.races.filter((r) => r.id !== id)
    save()
  },

  // ---- secrets ----
  encryptionAvailable(): boolean {
    return safeStorage.isEncryptionAvailable()
  },
  setSecret(key: string, value: string | null): void {
    const data = load()
    if (!value) delete data.secrets[key]
    else if (safeStorage.isEncryptionAvailable())
      data.secrets[key] = 'enc:' + safeStorage.encryptString(value).toString('base64')
    else if (data.settings.requireSecretEncryption)
      throw new Error('This computer has no secure keychain, and Lorca is set to require encryption for stored tokens. Turn that off in Settings → Security to store it anyway, or install a keychain (e.g. gnome-keyring).')
    // Without an OS keychain (some Linux setups) fall back to obfuscated storage and say so in the UI.
    else data.secrets[key] = 'b64:' + Buffer.from(value, 'utf8').toString('base64')
    data.settings.azure.hasToken = !!data.secrets.azurePat
    save()
  },
  /** True when any stored token is only base64-obfuscated (no keychain). */
  hasObfuscatedSecret(): boolean {
    return Object.values(load().secrets).some((v) => v.startsWith('b64:'))
  },
  clearAllSecrets(): void {
    const data = load()
    data.secrets = {}
    data.settings.azure.hasToken = false
    save()
  },
  listSecretKeys(): string[] {
    return Object.keys(load().secrets)
  },
  // ---- phone devices ----
  phoneDevices(): PhoneDevice[] {
    return load().phoneDevices
  },
  savePhoneDevice(d: PhoneDevice): void {
    const data = load()
    data.phoneDevices = [...data.phoneDevices.filter((x) => x.id !== d.id), d].slice(-50)
    save()
  },
  removePhoneDevice(id: string): void {
    const data = load()
    data.phoneDevices = data.phoneDevices.filter((x) => x.id !== id)
    save()
  },
  // ---- project trust ----
  isTrusted(projectId: string): boolean {
    return !!load().projects.find((p) => p.id === projectId)?.trusted
  },
  getSecret(key: string): string | null {
    const raw = load().secrets[key]
    if (!raw) return null
    try {
      if (raw.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(raw.slice(4), 'base64'))
      if (raw.startsWith('b64:')) return Buffer.from(raw.slice(4), 'base64').toString('utf8')
    } catch {
      return null
    }
    return null
  }
}

/** Autopilot and history live in the same file; kept separate from the core store API. */
export const extraStore = {
  autopilot(projectId: string): AutopilotItem[] {
    return load().autopilot[projectId] ?? []
  },
  saveAutopilot(projectId: string, items: AutopilotItem[]): void {
    load().autopilot[projectId] = items.slice(-200)
    save()
  },
  history(): HistoryEntry[] {
    return load().history
  },
  saveHistory(e: HistoryEntry): void {
    const data = load()
    data.history = [...data.history.filter((x) => x.id !== e.id), e].slice(-500)
    save()
  },
  removeHistory(ids: string[]): void {
    const data = load()
    data.history = data.history.filter((x) => !ids.includes(x.id))
    save()
  },
  runs(): AgentRun[] {
    return load().runs
  },
  saveRun(r: AgentRun): void {
    const data = load()
    data.runs = [...data.runs.filter((x) => x.id !== r.id), r].slice(-400)
    save()
  },
  removeRun(id: string): void {
    const data = load()
    data.runs = data.runs.filter((x) => x.id !== id)
    save()
  },
  markScheduleRun(id: string, at: number): void {
    const s = load().settings.schedules.find((x) => x.id === id)
    if (s) {
      s.lastRun = at
      save()
    }
  }
}
