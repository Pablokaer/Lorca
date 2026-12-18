import type { Terminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import type { SearchAddon } from '@xterm/addon-search'
import { useStore } from './store'

/** Live xterm instances by session id. They outlive React re-renders. */
interface Entry {
  term: Terminal
  fit: FitAddon
  search?: SearchAddon
}
const registry = new Map<string, Entry>()
const early = new Map<string, string>()

export function registerTerminal(id: string, term: Terminal, fit: FitAddon, search?: SearchAddon): void {
  registry.set(id, { term, fit, search })
  const buffered = early.get(id)
  if (buffered) {
    term.write(buffered)
    early.delete(id)
  }
}

export function unregisterTerminal(id: string): void {
  registry.get(id)?.term.dispose()
  registry.delete(id)
  early.delete(id)
}

export function getTerminal(id: string): Entry | undefined {
  return registry.get(id)
}

function isVisible(id: string): boolean {
  const st = useStore.getState()
  const s = st.sessions.find((x) => x.id === id)
  if (!s || !document.hasFocus() || st.selectedProjectId !== s.projectId) return false
  const pair = st.split[s.projectId]
  return st.activeSession[s.projectId] === id || pair?.left === id || pair?.right === id
}

let wired = false
/** Connects main-process events to the UI. Call once. */
export function wireSessionEvents(): void {
  if (wired) return
  wired = true
  const pod = window.pod
  pod.pty.onData((id, data) => {
    const e = registry.get(id)
    if (e) e.term.write(data)
    else early.set(id, ((early.get(id) ?? '') + data).slice(-200_000))
  })
  pod.pty.onExit((id, code) => {
    registry.get(id)?.term.write(`\r\n\x1b[2m[process exited with code ${code}]\x1b[0m\r\n`)
    const st = useStore.getState()
    st.set({ exited: { ...st.exited, [id]: code } })
  })
  pod.sessions.onStatus((s) => {
    const st = useStore.getState()
    const patch: Parameters<typeof st.set>[0] = { status: { ...st.status, [s.id]: s } }
    if ((s.state === 'done' || s.state === 'waiting') && !isVisible(s.id)) patch.unread = { ...st.unread, [s.id]: true }
    st.set(patch)
  })
  pod.sessions.onUsage((id, u) => {
    const st = useStore.getState()
    st.set({ usage: { ...st.usage, [id]: u } })
  })
  pod.sessions.onAdded((s) => useStore.getState().addSession(s, false))
  pod.sessions.onUpdate((s) => useStore.getState().updateSession(s))
  pod.sessions.onRemoved((id) => {
    unregisterTerminal(id)
    useStore.getState().removeSession(id)
  })
  pod.chains.onProgress((p) => {
    const st = useStore.getState()
    st.set({ chain: { ...st.chain, [p.sessionId]: p.state === 'running' ? p : undefined } })
    if (p.state === 'done') st.showToast(`${p.label}: all ${p.total} step${p.total === 1 ? '' : 's'} finished`)
    if (p.state === 'failed') st.showToast(`${p.label} stopped: ${p.error}`)
    if (p.state === 'cancelled') st.showToast(`${p.label} cancelled`)
  })
  pod.pty.onFocusRequest((id) => {
    const st = useStore.getState()
    const session = st.sessions.find((s) => s.id === id)
    if (!session) return
    st.selectProject(session.projectId)
    st.setActiveSession(session.projectId, id)
  })
  pod.onToast((m) => useStore.getState().showToast(m))
  pod.checks.onUpdate((r) => {
    const st = useStore.getState()
    st.set({ checks: { ...st.checks, [r.sessionId]: r } })
  })
  pod.runs.onUpdate((run, removedId) => {
    const st = useStore.getState()
    const rest = st.runs.filter((r) => r.id !== (run?.id ?? removedId))
    st.set({ runs: run ? [run, ...rest].sort((a, b) => b.startedAt - a.startedAt) : rest })
  })
  pod.runs.list().then((runs) => useStore.getState().set({ runs }))
  pod.checks.all().then((list) => {
    const st = useStore.getState()
    st.set({ checks: { ...st.checks, ...Object.fromEntries(list.map((r) => [r.sessionId, r])) } })
  })

  // Agents that kept running (tmux/host) or whose tabs are restored after a restart.
  pod.sessions.list().then(async (list) => {
    const st = useStore.getState()
    const status = { ...st.status }
    const usage = { ...st.usage }
    for (const { info, status: s, usage: u } of list) {
      st.addSession(info, false)
      if (s) status[info.id] = s
      if (u) usage[info.id] = u
      if (registry.has(info.id)) continue
      // Show what the terminal showed before, including output produced while Lorca was closed.
      let buf = info.persistent ? await pod.pty.restoreBuffer(info.id).catch(() => '') : ''
      if (!buf) buf = await pod.pty.tail(info.id).catch(() => '')
      if (info.stopped) buf += `\r\n\x1b[2m—— agent stopped while Lorca was closed · press Enter, or use "Start a new shell" ——\x1b[0m\r\n`
      if (buf) early.set(info.id, buf + (early.get(info.id) ?? ''))
    }
    st.set({ status, usage })
    await restoreLayout(list.map((x) => x.info.id))
  })
}

/** Restores the focused project, the active tab per project and split panes. */
async function restoreLayout(validIds: string[]): Promise<void> {
  const layout = await window.pod.layout.get().catch(() => null)
  if (!layout) return
  const ids = new Set(validIds)
  const st = useStore.getState()
  const activeSession: Record<string, string | undefined> = {}
  for (const [pid, id] of Object.entries(layout.activeSession ?? {})) if (id && ids.has(id)) activeSession[pid] = id
  const split: Record<string, { left: string; right: string } | undefined> = {}
  for (const [pid, pair] of Object.entries(layout.split ?? {})) {
    if (pair && ids.has(pair.left) && ids.has(pair.right)) split[pid] = pair
  }
  const projects = useStore.getState().projects
  const selectedProjectId =
    layout.selectedProjectId && projects.some((p) => p.id === layout.selectedProjectId)
      ? layout.selectedProjectId
      : st.selectedProjectId
  st.set({ activeSession: { ...st.activeSession, ...activeSession }, split: { ...st.split, ...split }, selectedProjectId })
}

let layoutTimer: ReturnType<typeof setTimeout> | undefined
/** Saves the layout (debounced) whenever the focused project, active tab or splits change. */
export function wireLayoutPersistence(): void {
  let prev = ''
  useStore.subscribe((s) => {
    const snapshot = JSON.stringify({ p: s.selectedProjectId, a: s.activeSession, sp: s.split })
    if (snapshot === prev) return
    prev = snapshot
    clearTimeout(layoutTimer)
    layoutTimer = setTimeout(() => {
      window.pod.layout.save({ selectedProjectId: s.selectedProjectId, activeSession: s.activeSession, split: s.split })
    }, 500)
  })
}

/** Types text into the active terminal of the selected project, without pressing Enter. */
export function typeIntoActive(text: string): boolean {
  const st = useStore.getState()
  const pid = st.selectedProjectId
  const sid = pid ? st.activeSession[pid] : undefined
  if (!sid || st.exited[sid] !== undefined) return false
  window.pod.pty.write(sid, text)
  registry.get(sid)?.term.focus()
  return true
}

/** Text currently in a terminal's buffer (the GPU renderer has no DOM text). Used by tests and DevTools. */
export function terminalText(id: string): string {
  const t = registry.get(id)?.term
  if (!t) return ''
  const b = t.buffer.active
  const out: string[] = []
  for (let i = 0; i < b.length; i++) {
    const line = b.getLine(i)
    const text = line?.translateToString(true) ?? ''
    // Soft-wrapped rows continue the previous line.
    if (line?.isWrapped && out.length) out[out.length - 1] += text
    else out.push(text)
  }
  return out.join('\n')
}
;(window as unknown as { __podTerminalText: typeof terminalText }).__podTerminalText = terminalText
;(window as unknown as { __podSelectAll: (id: string) => void }).__podSelectAll = (id) => registry.get(id)?.term.selectAll()
