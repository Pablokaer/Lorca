import { useStore } from '../store'
import { Icon } from './Icon'

export function ProjectSidebar(): JSX.Element {
  const projects = useStore((s) => s.projects)
  const selected = useStore((s) => s.selectedProjectId)
  const sessions = useStore((s) => s.sessions)
  const status = useStore((s) => s.status)
  const usage = useStore((s) => s.usage)
  const unread = useStore((s) => s.unread)
  const { selectProject, loadProjects, set, showToast } = useStore.getState()

  const openLocal = async (): Promise<void> => {
    const p = await window.pod.projects.openLocal()
    if (p) {
      await loadProjects()
      selectProject(p.id)
    }
  }

  const remove = async (id: string, name: string): Promise<void> => {
    if (!confirm(`Remove "${name}" from Lorca? Files on disk are not touched.`)) return
    for (const s of useStore.getState().sessions.filter((x) => x.projectId === id))
      useStore.getState().removeSession(s.id)
    await window.pod.projects.remove(id)
    await loadProjects()
    showToast(`Removed ${name}`)
  }

  return (
    <aside className="left">
      <div className="brand">
        <span className="logo" /> Lorca
      </div>
      <div className="left-actions">
        <button className="btn primary" onClick={() => set({ cloneOpen: true })}>
          Clone from URL
        </button>
        <button className="btn" onClick={openLocal}>
          Open local folder
        </button>
      </div>
      <div className="section-title">Projects</div>
      <ul className="project-list">
        {projects.length === 0 && <li className="empty">No projects yet. Clone or open one above.</li>}
        {projects.map((p) => {
          const own = sessions.filter((s) => s.projectId === p.id)
          const states = own.map((s) => status[s.id]?.state)
          const active = states.includes('working')
          const needs = states.includes('waiting')
          const waiting = own.some((s) => unread[s.id])
          const cost = own.reduce((a, s) => a + (usage[s.id]?.costUsd ?? 0), 0)
          return (
            <li
              key={p.id}
              className={`project ${p.id === selected ? 'selected' : ''} ${p.missing ? 'missing' : ''}`}
              onClick={() => selectProject(p.id)}
              title={p.path}
            >
              <div className="project-row">
                <span className={`dot ${needs ? 'waiting' : active ? 'working' : waiting ? 'done' : own.length ? 'idle' : ''}`} />
                <span className="project-name">{p.name}</span>
                {cost > 0 && <span className="muted small" title="Estimated cost of the open agents">${cost.toFixed(2)}</span>}
                {own.length > 0 && <span className="badge">{own.length}</span>}
                <button
                  className="icon-btn hover-only"
                  title="Project settings"
                  onClick={(e) => {
                    e.stopPropagation()
                    set({ projectSettingsOpen: p.id })
                  }}
                >
                  <Icon name="gear" />
                </button>
                <button
                  className="icon-btn hover-only"
                  title="Remove from list"
                  onClick={(e) => {
                    e.stopPropagation()
                    remove(p.id, p.name)
                  }}
                >
                  <Icon name="close" />
                </button>
              </div>
              <div className="project-path">{p.missing ? 'Folder not found' : p.path}</div>
            </li>
          )
        })}
      </ul>
      <div className="left-footer">
        <button className="btn ghost" onClick={() => set({ skillsOpen: true })}>
          Skills
        </button>
        <button className="btn ghost" onClick={() => window.pod.shortcuts.editUserFile()}>
          Shortcuts file
        </button>
        <button className="btn ghost" onClick={() => set({ settingsOpen: true })}>
          Settings
        </button>
        <button className="btn ghost" onClick={() => set({ center: { kind: 'history' } })} title="Ctrl Shift H">
          History
        </button>
      </div>
    </aside>
  )
}
