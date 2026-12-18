import { useEffect, useMemo, useRef, useState } from 'react'
import { errMsg, useActiveRoot, useStore } from '../store'
import { explainLastRun, togglePanel } from '../keys'

interface Command {
  id: string
  label: string
  hint?: string
  group: 'Actions' | 'Projects' | 'Terminals' | 'Files'
  run(): void
}

/** Subsequence match with a bonus for consecutive and word-start hits. Higher is better; null: no match. */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  if (!q) return 0
  let score = 0
  let ti = 0
  let last = -2
  for (const ch of q) {
    const i = t.indexOf(ch, ti)
    if (i < 0) return null
    score += i === last + 1 ? 3 : 1
    if (i === 0 || /[\s/._-]/.test(t[i - 1])) score += 2
    last = i
    ti = i + 1
  }
  return score - t.length * 0.01
}

export function CommandBar(): JSX.Element {
  const projects = useStore((s) => s.projects)
  const sessions = useStore((s) => s.sessions)
  const settings = useStore((s) => s.settings)
  const pid = useStore((s) => s.selectedProjectId)
  const root = useActiveRoot()
  const st = useStore.getState()
  const [q, setQ] = useState('')
  const [index, setIndex] = useState(0)
  const [files, setFiles] = useState<string[]>([])
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (root) window.pod.files(root.projectId, root.root).then(setFiles).catch(() => setFiles([]))
  }, [root?.root])

  const close = (): void => st.set({ commandOpen: false })
  const act = (fn: () => void) => () => {
    close()
    fn()
  }

  const commands = useMemo<Command[]>(() => {
    const list: Command[] = []
    const a = (id: string, label: string, run: () => void, hint?: string): void => {
      list.push({ id, label, hint, group: 'Actions', run: act(run) })
    }
    if (pid && settings) {
      for (const [key, agent] of Object.entries(settings.agents)) {
        a(`new-${key}`, `New ${agent.label}`, () => window.pod.pty.create(pid, key).then((s) => useStore.getState().addSession(s)).catch((e) => st.showToast(errMsg(e))))
        a(`new-wt-${key}`, `New ${agent.label} on its own branch`, () =>
          window.pod.pty.create(pid, key, { worktree: 'new' }).then((s) => useStore.getState().addSession(s)).catch((e) => st.showToast(errMsg(e)))
        )
      }
      a('race', 'Race: one task, several agents', () => st.set({ raceOpen: true }))
      a('project-settings', 'Project settings', () => st.set({ projectSettingsOpen: pid }))
      a('changes', 'Show changes', () => st.set({ rightTab: 'changes' }))
      a('work', 'Show work items', () => st.set({ rightTab: 'work' }))
      a('review', 'Show pull request review', () => st.set({ rightTab: 'review' }))
      a('security', 'Security review of this project', () => st.set({ center: { kind: 'security' } }), 'Ctrl Shift S')
      a('search', 'Search and replace across the project', () => st.set({ center: { kind: 'search' } }))
      a('metrics', 'Metrics dashboard', () => st.set({ center: { kind: 'metrics' } }))
      a('activity', 'Activity feed (recent runs and approvals)', () => st.set({ center: { kind: 'activity' } }))
      a('quick-open', 'Go to file', () => st.set({ quickOpen: true }), 'Ctrl Shift P')
      a('context', 'Project memory and pinned context', () => st.set({ center: { kind: 'context' } }))
      a('mcp', 'MCP servers for this project', () => st.set({ center: { kind: 'mcp' } }))
      a('supervisor', 'Split work across agents (supervisor)', () => st.set({ supervisorOpen: true }))
      a('plan', 'New planning agent (plan mode)', () =>
        window.pod.pty
          .create(pid, settings.defaultAgent, { permissionMode: 'plan' })
          .then((s) => useStore.getState().addSession(s))
          .catch((e) => st.showToast(errMsg(e)))
      )
      const active = st.activeSession[pid]
      if (active) {
        a('run-tests', 'Run tests on the active agent', () =>
          window.pod.sessions
            .runTests(active)
            .then((r) => st.showToast(r.state === 'pass' ? 'Tests passed' : `Tests ${r.state}`))
            .catch((e) => st.showToast(errMsg(e)))
        )
        a('inject-context', 'Send pinned context to the active agent', () =>
          window.pod.pins.inject(active).then((sent) => st.showToast(sent ? 'Context sent to the agent' : 'No pins to send'))
        )
        for (const [key, agent] of Object.entries(settings.agents))
          a(`handoff-${key}`, `Hand off to ${agent.label}`, () =>
            window.pod.sessions
              .handoff(active, key)
              .then((s) => useStore.getState().addSession(s))
              .catch((e) => st.showToast(errMsg(e)))
          )
      }
      for (const prof of settings.profiles)
        a(`profile-${prof.id}`, `New agent: ${prof.name}`, () =>
          window.pod.pty
            .create(pid, prof.agent, { model: prof.model, permissionMode: prof.permissionMode, worktree: prof.worktree ? 'new' : undefined, profileId: prof.id, initialLine: prof.primer })
            .then((s) => useStore.getState().addSession(s))
            .catch((e) => st.showToast(errMsg(e)))
        )
    }
    a('shortcuts', 'Skill shortcuts', () => st.set({ overlayOpen: true }), 'Ctrl K')
    a('history', 'Search past sessions', () => st.set({ center: { kind: 'history' } }), 'Ctrl Shift H')
    a('code-review', 'Code review of agent runs', () => st.set({ center: { kind: 'codeReview', sessionId: pid ? st.activeSession[pid] : undefined } }), 'Ctrl Shift D')
    a('explain-run', 'Explain what the agent did (last run)', () => void explainLastRun(), 'Ctrl Shift E')
    a('settings', 'Settings', () => st.set({ settingsOpen: true }))
    a('theme', 'Toggle high-contrast theme', () => {
      const next = settings?.theme === 'high-contrast' ? 'dark' : 'high-contrast'
      window.pod.settings.update({ theme: next }).then((s) => useStore.getState().set({ settings: s }))
    })
    a('skills', 'Skills', () => st.set({ skillsOpen: true }))
    a('new-skill', 'New skill', () => st.set({ skillBuilderOpen: true }))
    a('clone', 'Clone a repository', () => st.set({ cloneOpen: true }))
    a('open', 'Open a local folder', async () => {
      const p = await window.pod.projects.openLocal()
      if (p) {
        await useStore.getState().loadProjects()
        useStore.getState().selectProject(p.id)
      }
    })
    a('find', 'Find in terminal', () => st.set({ findOpen: true }), 'Ctrl Shift F')
    a('toggle-left', 'Show or hide the projects sidebar', () => togglePanel('left'), 'Ctrl Shift B')
    a('toggle-right', 'Show or hide files and changes', () => togglePanel('right'), 'Ctrl Shift L')
    a('zoom-in', 'Zoom in', () => void window.pod.ui.zoom('in'), 'Ctrl +')
    a('zoom-out', 'Zoom out', () => void window.pod.ui.zoom('out'), 'Ctrl -')
    a('zoom-reset', 'Reset zoom', () => void window.pod.ui.zoom('reset'), 'Ctrl 0')
    a('devtools', 'Developer tools', () => void window.pod.ui.devtools())
    a('reload', 'Reload the window (agents keep running)', () => location.reload())
    a('quit-completely', 'Quit completely (stop all agents)', () => void window.pod.app.quitCompletely(), 'Ctrl Shift Q')
    a('diagnostics', 'Copy diagnostics', () => window.pod.diagnostics.copy().then(() => st.showToast('Diagnostics copied to the clipboard')))
    for (const p of projects) list.push({ id: `p-${p.id}`, label: p.name, hint: p.path, group: 'Projects', run: act(() => st.selectProject(p.id)) })
    for (const s of sessions) {
      const p = projects.find((x) => x.id === s.projectId)
      list.push({
        id: `s-${s.id}`,
        label: s.title,
        hint: p?.name,
        group: 'Terminals',
        run: act(() => {
          st.selectProject(s.projectId)
          useStore.getState().setActiveSession(s.projectId, s.id)
        })
      })
    }
    if (root)
      for (const f of files)
        list.push({ id: `f-${f}`, label: f, group: 'Files', run: act(() => st.set({ center: { kind: 'editor', path: `${root.root}/${f}` } })) })
    return list
  }, [projects, sessions, settings, pid, files, root?.root])

  const shown = useMemo(() => {
    if (!q.trim()) return commands.filter((c) => c.group !== 'Files').slice(0, 60)
    return commands
      .map((c) => ({ c, s: fuzzyScore(q.trim(), c.label) }))
      .filter((x) => x.s !== null)
      .sort((a, b) => b.s! - a.s! || (a.c.group === 'Files' ? 1 : 0) - (b.c.group === 'Files' ? 1 : 0))
      .slice(0, 60)
      .map((x) => x.c)
  }, [q, commands])

  useEffect(() => setIndex(0), [q])
  useEffect(() => {
    listRef.current?.querySelector('.cmd.selected')?.scrollIntoView({ block: 'nearest' })
  }, [index])

  return (
    <div className="overlay-backdrop fixed" onMouseDown={close}>
      <div
        className="overlay command-bar"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close()
          else if (e.key === 'ArrowDown') (e.preventDefault(), setIndex((i) => Math.min(i + 1, shown.length - 1)))
          else if (e.key === 'ArrowUp') (e.preventDefault(), setIndex((i) => Math.max(i - 1, 0)))
          else if (e.key === 'Enter') (e.preventDefault(), shown[index]?.run())
        }}
      >
        <input className="overlay-search" autoFocus placeholder="Type a command, project, terminal or file…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="overlay-list" ref={listRef}>
          {shown.length === 0 && <div className="muted pad">Nothing matches.</div>}
          {shown.map((c, i) => (
            <div key={c.id} className={`cmd ${i === index ? 'selected' : ''}`} onMouseEnter={() => setIndex(i)} onClick={c.run}>
              <span className="cmd-group">{c.group}</span>
              <span className="cmd-label">{c.label}</span>
              {c.hint && <span className="muted small cmd-hint">{c.hint}</span>}
            </div>
          ))}
        </div>
        <div className="overlay-foot">
          <span className="muted small">Ctrl 1–9 tabs · Ctrl Shift D code review · Ctrl Shift E explain last run · Ctrl Shift T new agent · Ctrl Shift H history</span>
        </div>
      </div>
    </div>
  )
}
