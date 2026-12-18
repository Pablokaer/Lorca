import { useStore } from './store'
import { unregisterTerminal } from './terminals'

/** Keyboard shortcuts Lorca handles itself (they never reach the terminal). */
/** Copy/paste inside terminals: Ctrl+Shift+C/V everywhere, plus Ctrl+V on Windows. */
export function clipboardKey(e: KeyboardEvent): boolean {
  if (!e.ctrlKey || e.altKey || e.metaKey) return false
  const k = e.key.toLowerCase()
  if (e.shiftKey && (k === 'c' || k === 'v')) return true
  return !e.shiftKey && k === 'v' && window.pod.platform === 'win32'
}

export function isAppShortcut(e: KeyboardEvent): boolean {
  const mod = e.metaKey || e.ctrlKey
  if (!mod || e.altKey) return false
  const k = e.key.toLowerCase()
  if (['=', '+', '-', '0'].includes(k)) return true
  if (e.shiftKey && ['b', 'l'].includes(k)) return true
  if (!e.shiftKey && (k === 'k' || k === 'p')) return true
  if (!e.shiftKey && /^[1-9]$/.test(k)) return true
  if (k === 'tab') return true
  if (e.shiftKey && ['t', 'w', 'h', 'f', 'e', 'd', 's', 'p'].includes(k)) return true
  return false
}

export function handleAppShortcut(e: KeyboardEvent): boolean {
  if (!isAppShortcut(e)) return false
  e.preventDefault()
  const st = useStore.getState()
  const pid = st.selectedProjectId
  const own = pid ? st.sessions.filter((s) => s.projectId === pid) : []
  const k = e.key.toLowerCase()
  if (k === 'k') st.set({ overlayOpen: !st.overlayOpen, commandOpen: false })
  else if (k === 'p' && e.shiftKey) st.set({ quickOpen: !st.quickOpen })
  else if (k === 'p') st.set({ commandOpen: !st.commandOpen, overlayOpen: false })
  else if (/^[1-9]$/.test(k)) {
    const s = own[Number(k) - 1]
    if (s && pid) st.setActiveSession(pid, s.id)
  } else if (k === 'tab' && pid && own.length) {
    const i = own.findIndex((s) => s.id === st.activeSession[pid])
    const next = own[(i + (e.shiftKey ? -1 : 1) + own.length) % own.length]
    st.setActiveSession(pid, next.id)
  } else if (k === 't' && pid && st.settings) {
    window.pod.pty.create(pid, st.settings.defaultAgent).then((s) => useStore.getState().addSession(s))
  } else if (k === 'w' && pid) {
    const sid = st.activeSession[pid]
    const s = own.find((x) => x.id === sid)
    if (s && !s.worktree) {
      window.pod.pty.kill(s.id).then(() => {
        unregisterTerminal(s.id)
        useStore.getState().removeSession(s.id)
      })
    } else if (s) st.showToast('Close worktree tabs with the × on the tab, so you can choose what happens to the folder.')
  } else if (k === 'h') st.set({ center: st.center?.kind === 'history' ? null : { kind: 'history' } })
  else if (k === 'f') st.set({ findOpen: !st.findOpen })
  else if (k === '=' || k === '+') void window.pod.ui.zoom('in')
  else if (k === '-') void window.pod.ui.zoom('out')
  else if (k === '0') void window.pod.ui.zoom('reset')
  else if (k === 'b') togglePanel('left')
  else if (k === 'l') togglePanel('right')
  else if (k === 'd') st.set({ center: st.center?.kind === 'codeReview' ? null : { kind: 'codeReview', sessionId: pid ? st.activeSession[pid] : undefined } })
  else if (k === 'e') explainLastRun()
  else if (k === 's') st.set({ center: st.center?.kind === 'security' ? null : { kind: 'security' } })
  return true
}

/** Opens the code review on the active agent's last run and has a reviewer agent explain it. */
export async function explainLastRun(): Promise<void> {
  const st = useStore.getState()
  const pid = st.selectedProjectId
  const sid = pid ? st.activeSession[pid] : undefined
  const session = st.sessions.find((s) => s.id === sid)
  const target = session?.inReview ? undefined : session?.reviewOf ? st.sessions.find((s) => s.id === session.reviewOf) : session
  if (!target) return st.showToast('Select an agent tab first.')
  const run = await window.pod.runs.last(target.id)
  if (!run) return st.showToast(`${target.title} has no finished run with changes yet.`)
  st.set({ center: { kind: 'codeReview', sessionId: target.id, runId: run.id, explain: true } })
}

export function togglePanel(which: 'left' | 'right'): void {
  const st = useStore.getState()
  const key = which === 'left' ? 'leftHidden' : 'rightHidden'
  const next = !st[key]
  st.set({ [key]: next } as Partial<ReturnType<typeof useStore.getState>>)
  try {
    localStorage.setItem(`pod.${key}`, next ? '1' : '0')
  } catch {
    /* not persisted */
  }
}
