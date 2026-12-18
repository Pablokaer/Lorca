import { useEffect, useState } from 'react'
import type { AgentRun } from '@shared/types'
import { useStore } from '../store'

/** A chronological feed of recent agent runs and pending approvals for the project. */
export function ActivityView({ projectId }: { projectId: string }): JSX.Element {
  const set = useStore((s) => s.set)
  const approvals = useStore((s) => s.approvals)
  const [runs, setRuns] = useState<AgentRun[]>([])

  useEffect(() => {
    let live = true
    window.pod.runs.list(projectId).then((r) => live && setRuns([...r].sort((a, b) => b.startedAt - a.startedAt)))
    return () => {
      live = false
    }
  }, [projectId])

  return (
    <div className="center-view activity-view">
      <div className="center-head">
        <h2>Activity</h2>
        <button className="btn small ghost" onClick={() => set({ center: null })}>
          Back to terminal
        </button>
      </div>

      {approvals.length > 0 && (
        <section>
          <h3>Waiting for you</h3>
          <ul className="activity-list">
            {approvals.map((a) => (
              <li key={a.id} className="activity-row approval">
                <span className="activity-when">now</span>
                <span className="activity-main">
                  <b>{a.title}</b> {a.message}
                </span>
                <span className="activity-actions">
                  <button className="btn small" onClick={() => window.pod.approvals.resolve(a.id, false)}>
                    Deny
                  </button>
                  <button className="btn small primary" onClick={() => window.pod.approvals.resolve(a.id, true)}>
                    Approve
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3>Recent runs</h3>
        {!runs.length ? (
          <p className="muted">No runs recorded yet.</p>
        ) : (
          <ul className="activity-list">
            {runs.slice(0, 100).map((r) => (
              <li key={r.id} className="activity-row">
                <span className="activity-when">{when(r.startedAt)}</span>
                <span className="activity-main">
                  <b>{r.sessionTitle}</b>
                  <span className="muted"> · {r.files.length} file(s)</span>
                  {r.outcome && <span className={`activity-badge ${r.outcome}`}>{r.outcome}</span>}
                </span>
                <span className="activity-actions">
                  <button className="btn small ghost" onClick={() => set({ center: { kind: 'codeReview', sessionId: r.sessionId, runId: r.id } })}>
                    Review
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function when(ts: number): string {
  const diff = Date.now() - ts
  const m = Math.round(diff / 60000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  return new Date(ts).toISOString().slice(0, 10)
}
