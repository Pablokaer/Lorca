import { create } from 'zustand'
import type { AgentRun, AppSettings, Approval, ChainProgress, CheckResult, Project, SecretFinding, SessionInfo, SessionStatus, Usage } from '@shared/types'

export type ProjectRow = Project & { missing: boolean; hasOwnActions?: boolean }

/** What covers the terminal area, if anything. */
export type CenterView =
  | { kind: 'diff'; cwd: string; file: string; staged: boolean; untracked: boolean }
  | { kind: 'editor'; path: string }
  | { kind: 'compare'; raceId: string }
  | { kind: 'history'; sessionId?: string }
  | { kind: 'codeReview'; runId?: string; sessionId?: string; explain?: boolean }
  | { kind: 'security' }
  | { kind: 'search' }
  | { kind: 'metrics' }
  | { kind: 'context' }
  | { kind: 'activity' }
  | { kind: 'mcp' }
  | null

interface State {
  projects: ProjectRow[]
  selectedProjectId: string | null
  sessions: SessionInfo[]
  /** Active terminal per project. */
  activeSession: Record<string, string | undefined>
  /** Two terminals side by side, per project. The active one has keyboard focus. */
  split: Record<string, { left: string; right: string } | undefined>
  /** Run session whose preview is open, per project. */
  previewSession: Record<string, string | undefined>
  status: Record<string, SessionStatus | undefined>
  usage: Record<string, Usage | undefined>
  chain: Record<string, ChainProgress | undefined>
  exited: Record<string, number | undefined>
  /** Sessions that finished or need input while the user was looking elsewhere. */
  unread: Record<string, boolean>
  rightTab: 'files' | 'changes' | 'work' | 'review'
  center: CenterView
  settings: AppSettings | null
  overlayOpen: boolean
  cloneOpen: boolean
  skillsOpen: boolean
  skillBuilderOpen: boolean
  settingsOpen: boolean
  raceOpen: boolean
  commandOpen: boolean
  quickOpen: boolean
  supervisorOpen: boolean
  projectSettingsOpen: string | null
  checkView: string | null
  checks: Record<string, CheckResult | undefined>
  /** Recorded agent runs, newest first. */
  runs: AgentRun[]
  findOpen: boolean
  leftHidden: boolean
  rightHidden: boolean
  /** Push blocked by the secret check: what was found and how to push anyway. */
  secrets: { findings: SecretFinding[]; retry: () => Promise<unknown>; cancel: () => void } | null
  toast: string | null
  /** Pending approval requests from agents. */
  approvals: Approval[]

  loadProjects(): Promise<void>
  selectProject(id: string | null): void
  addSession(s: SessionInfo, activate?: boolean): void
  updateSession(s: SessionInfo): void
  removeSession(id: string): void
  setActiveSession(projectId: string, id: string | undefined): void
  set(partial: Partial<State>): void
  showToast(msg: string): void
}

let toastTimer: ReturnType<typeof setTimeout> | undefined

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

export const useStore = create<State>((set, get) => ({
  projects: [],
  selectedProjectId: null,
  sessions: [],
  activeSession: {},
  split: {},
  previewSession: {},
  status: {},
  usage: {},
  chain: {},
  exited: {},
  unread: {},
  rightTab: 'files',
  center: null,
  settings: null,
  overlayOpen: false,
  cloneOpen: false,
  skillsOpen: false,
  skillBuilderOpen: false,
  settingsOpen: false,
  raceOpen: false,
  commandOpen: false,
  quickOpen: false,
  supervisorOpen: false,
  projectSettingsOpen: null,
  checkView: null,
  checks: {},
  runs: [],
  findOpen: false,
  leftHidden: readFlag('pod.leftHidden'),
  rightHidden: readFlag('pod.rightHidden'),
  secrets: null,
  toast: null,
  approvals: [],

  async loadProjects() {
    const projects = await window.pod.projects.list()
    const sel = get().selectedProjectId
    set({
      projects,
      selectedProjectId: sel && projects.some((p) => p.id === sel) ? sel : (projects[0]?.id ?? null)
    })
  },
  selectProject(id) {
    set((st) => {
      const sid = id ? st.activeSession[id] : undefined
      return {
        selectedProjectId: id,
        overlayOpen: false,
        center: null,
        unread: sid ? { ...st.unread, [sid]: false } : st.unread
      }
    })
  },
  addSession(s, activate = true) {
    set((st) => {
      if (st.sessions.some((x) => x.id === s.id)) return {}
      return {
        sessions: [...st.sessions, s],
        activeSession:
          activate || !st.activeSession[s.projectId] ? { ...st.activeSession, [s.projectId]: s.id } : st.activeSession
      }
    })
  },
  updateSession(s) {
    set((st) => ({ sessions: st.sessions.map((x) => (x.id === s.id ? s : x)) }))
  },
  removeSession(id) {
    set((st) => {
      const s = st.sessions.find((x) => x.id === id)
      const sessions = st.sessions.filter((x) => x.id !== id)
      const activeSession = { ...st.activeSession }
      const split = { ...st.split }
      const previewSession = { ...st.previewSession }
      if (s) {
        const pair = split[s.projectId]
        if (pair && (pair.left === id || pair.right === id)) {
          split[s.projectId] = undefined
          if (activeSession[s.projectId] === id) activeSession[s.projectId] = pair.left === id ? pair.right : pair.left
        }
        if (activeSession[s.projectId] === id)
          activeSession[s.projectId] = sessions.filter((x) => x.projectId === s.projectId).pop()?.id
        if (previewSession[s.projectId] === id) previewSession[s.projectId] = undefined
      }
      return { sessions, activeSession, split, previewSession }
    })
  },
  setActiveSession(projectId, id) {
    set((st) => {
      const split = { ...st.split }
      const pair = split[projectId]
      const cur = st.activeSession[projectId]
      // A tab outside the split replaces whichever pane has focus.
      if (pair && id && pair.left !== id && pair.right !== id) {
        split[projectId] = pair.left === cur ? { left: id, right: pair.right } : { left: pair.left, right: id }
      }
      return {
        activeSession: { ...st.activeSession, [projectId]: id },
        split,
        unread: id ? { ...st.unread, [id]: false } : st.unread
      }
    })
  },
  set(partial) {
    set(partial)
  },
  showToast(msg) {
    clearTimeout(toastTimer)
    set({ toast: msg })
    toastTimer = setTimeout(() => set({ toast: null }), 4000)
  }
}))

/** The folder the right-hand panels show: the active session's folder, or the project root. */
export function useActiveRoot(): { projectId: string; root: string; session?: SessionInfo } | null {
  return useStore((s) => {
    const p = s.projects.find((x) => x.id === s.selectedProjectId)
    if (!p || p.missing) return null
    const sid = s.activeSession[p.id]
    const session = s.sessions.find((x) => x.id === sid && x.kind === 'agent')
    return rootCache(p.id, session?.cwd ?? p.path, session)
  })
}

// Keeps the selector result referentially stable so components do not re-render on every store change.
let lastRoot: { projectId: string; root: string; session?: SessionInfo } | null = null
function rootCache(projectId: string, root: string, session?: SessionInfo) {
  if (lastRoot && lastRoot.projectId === projectId && lastRoot.root === root && lastRoot.session === session) return lastRoot
  lastRoot = { projectId, root, session }
  return lastRoot
}

/** The session a message for `cwd` should go to: the active one if it runs there, else any agent there. */
export function sessionForRoot(cwd: string): SessionInfo | undefined {
  const st = useStore.getState()
  const pid = st.selectedProjectId
  const active = st.sessions.find((s) => s.id === (pid ? st.activeSession[pid] : undefined))
  if (active && active.cwd === cwd && active.kind === 'agent' && st.exited[active.id] === undefined) return active
  return st.sessions.find((s) => s.cwd === cwd && s.kind === 'agent' && st.exited[s.id] === undefined)
}

/** Electron prefixes IPC errors with "Error invoking remote method ...: Error: ". */
export function errMsg(e: unknown): string {
  return String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function formatTokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
}

export function formatUsage(u?: Usage): string {
  if (!u || !u.turns) return ''
  const tokens = u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens
  return u.costUsd !== undefined ? `$${u.costUsd.toFixed(2)}` : `${formatTokens(tokens)} tok`
}

/**
 * Runs a push-like action; if the secret check blocks it, shows what was found and lets the
 * user retry with the check skipped.
 */
export async function withSecretGuard<T>(action: (force: boolean) => Promise<T>): Promise<T | undefined> {
  try {
    return await action(false)
  } catch (e) {
    const msg = errMsg(e)
    const m = /^SECRETS:(.*)$/s.exec(msg)
    const hook = /^SECRETS-HOOK:(.*)$/s.exec(msg)
    if (!m && !hook) throw e
    const findings = m
      ? (JSON.parse(m[1]) as SecretFinding[])
      : [{ rule: 'Blocked by the pre-push hook', preview: hook![1].split('\n').slice(1, 3).join(' ').slice(0, 160), strong: true }]
    return new Promise<T | undefined>((resolve, reject) => {
      useStore.getState().set({
        secrets: {
          findings,
          retry: () =>
            action(true).then(
              (r) => resolve(r),
              (err) => reject(err)
            ),
          cancel: () => resolve(undefined)
        }
      })
    })
  }
}

// Handy when debugging from DevTools: __podStore.getState()
;(window as unknown as { __podStore: typeof useStore }).__podStore = useStore
