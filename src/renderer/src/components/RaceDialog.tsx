import { useState } from 'react'
import { errMsg, useStore } from '../store'

/** One task, several agents, each on its own branch. */
export function RaceDialog({ projectId }: { projectId: string }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const { set, showToast } = useStore.getState()
  const agents = settings ? Object.entries(settings.agents).filter(([, a]) => a.command) : []
  const [prompt, setPrompt] = useState('')
  const [counts, setCounts] = useState<Record<string, number>>(() =>
    Object.fromEntries(agents.map(([k], i) => [k, i < 2 ? 1 : 0]))
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const total = Object.values(counts).reduce((a, b) => a + b, 0)

  const start = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const list = Object.entries(counts).flatMap(([k, n]) => Array(n).fill(k) as string[])
      const race = await window.pod.races.start(projectId, prompt, list)
      showToast(`Started ${list.length} agents on their own branches. Open Compare when they finish.`)
      set({ raceOpen: false })
      const first = race.sessionIds[0]
      if (first) useStore.getState().setActiveSession(projectId, first)
    } catch (e) {
      setError(errMsg(e))
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={() => !busy && set({ raceOpen: false })}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Race: one task, several agents</h2>
        <p className="muted small">
          Each agent gets its own branch and folder, and receives the same task once it is ready. When they are done, use
          Compare to see their changes side by side and keep the best one.
        </p>
        <label>
          Task
          <textarea
            className="textarea"
            autoFocus
            rows={5}
            value={prompt}
            placeholder="e.g. Add pagination to the /orders endpoint with tests"
            onChange={(e) => setPrompt(e.target.value)}
          />
        </label>
        <div className="race-agents">
          {agents.map(([k, a]) => (
            <div key={k} className="race-agent">
              <span>{a.label}</span>
              <div className="stepper">
                <button className="mini" disabled={!counts[k]} onClick={() => setCounts({ ...counts, [k]: Math.max(0, (counts[k] ?? 0) - 1) })}>
                  −
                </button>
                <span>{counts[k] ?? 0}</span>
                <button className="mini" disabled={total >= 6} onClick={() => setCounts({ ...counts, [k]: (counts[k] ?? 0) + 1 })}>
                  +
                </button>
              </div>
            </div>
          ))}
        </div>
        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <button className="btn ghost" disabled={busy} onClick={() => set({ raceOpen: false })}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || total < 2 || !prompt.trim()} onClick={start}>
            {busy ? 'Starting…' : `Start ${total} agents`}
          </button>
        </div>
      </div>
    </div>
  )
}
