import { useState } from 'react'
import { errMsg, useStore } from '../store'

/** Fan-out dialog: one agent per subtask, each in its own worktree, primed with that subtask. */
export function SupervisorDialog(): JSX.Element | null {
  const open = useStore((s) => s.supervisorOpen)
  const set = useStore((s) => s.set)
  const projectId = useStore((s) => s.selectedProjectId)
  const settings = useStore((s) => s.settings)
  const [text, setText] = useState('')
  const [agent, setAgent] = useState('')
  const [busy, setBusy] = useState(false)

  if (!open || !projectId || !settings) return null
  const agentKey = agent || settings.defaultAgent
  const tasks = text.split('\n').map((t) => t.trim()).filter(Boolean)

  async function run(): Promise<void> {
    setBusy(true)
    try {
      const made = await window.pod.supervisor.start(projectId!, tasks, agentKey)
      made.forEach((s) => useStore.getState().addSession(s))
      useStore.getState().showToast(`Started ${made.length} agent(s)`) // each in its own worktree
      set({ supervisorOpen: false })
      setText('')
    } catch (e) {
      useStore.getState().showToast(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={() => set({ supervisorOpen: false })}>
      <div className="modal" role="dialog" aria-label="Supervisor" onClick={(e) => e.stopPropagation()}>
        <h2>Split work across agents</h2>
        <p className="muted small">One subtask per line. Lorca starts one agent per line, each in its own branch/worktree, primed with that subtask.</p>
        <textarea
          autoFocus
          className="supervisor-input"
          placeholder={'Add input validation to the API\nWrite tests for the parser\nUpdate the README'}
          value={text}
          aria-label="Subtasks"
          onChange={(e) => setText(e.target.value)}
        />
        <div className="row">
          <label>
            Agent
            <select value={agentKey} onChange={(e) => setAgent(e.target.value)}>
              {Object.entries(settings.agents).map(([k, a]) => (
                <option key={k} value={k}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
          <span className="spacer" />
          <button className="btn small ghost" onClick={() => set({ supervisorOpen: false })}>
            Cancel
          </button>
          <button className="btn small primary" disabled={busy || !tasks.length} onClick={run}>
            Start {tasks.length || ''} agent{tasks.length === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </div>
  )
}
