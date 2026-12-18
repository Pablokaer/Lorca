import { useEffect, useState } from 'react'
import type { Metrics } from '@shared/types'
import { formatTokens, useStore } from '../store'

/** A dashboard of agent-run totals: runs, outcomes, cost and tokens over time and by agent. */
export function MetricsView({ projectId }: { projectId: string }): JSX.Element {
  const set = useStore((s) => s.set)
  const [m, setM] = useState<Metrics | null>(null)

  useEffect(() => {
    let live = true
    window.pod.metrics.get(projectId).then((r) => live && setM(r))
    return () => {
      live = false
    }
  }, [projectId])

  const maxDay = m ? Math.max(1, ...m.byDay.map((d) => d.runs)) : 1

  return (
    <div className="center-view metrics-view">
      <div className="center-head">
        <h2>Metrics</h2>
        <button className="btn small ghost" onClick={() => set({ center: null })}>
          Back to terminal
        </button>
      </div>
      {!m ? (
        <p className="muted">Loading…</p>
      ) : m.runs === 0 ? (
        <p className="muted">No recorded runs yet. Runs are recorded when an agent changes files (Settings → Review &amp; limits).</p>
      ) : (
        <div className="metrics-body">
          <div className="metric-tiles">
            <Tile label="Runs" value={String(m.runs)} />
            <Tile label="Committed" value={String(m.committed)} />
            <Tile label="Reverted" value={String(m.reverted)} />
            <Tile label="Est. cost" value={`$${m.costUsd.toFixed(2)}`} />
            <Tile label="Input tokens" value={formatTokens(m.inputTokens)} />
            <Tile label="Output tokens" value={formatTokens(m.outputTokens)} />
          </div>
          <h3>Runs per day</h3>
          <div className="metric-bars">
            {m.byDay.map((d) => (
              <div key={d.day} className="metric-bar-row">
                <span className="metric-day">{d.day.slice(5)}</span>
                <span className="metric-bar" style={{ width: `${(d.runs / maxDay) * 100}%` }} />
                <span className="metric-num">
                  {d.runs}
                  {d.costUsd ? ` · $${d.costUsd.toFixed(2)}` : ''}
                </span>
              </div>
            ))}
          </div>
          <h3>By agent</h3>
          <table className="metric-table">
            <tbody>
              {m.byAgent.map((a) => (
                <tr key={a.agent}>
                  <td>{a.agent}</td>
                  <td>{a.runs} runs</td>
                  <td>${a.costUsd.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function Tile({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="metric-tile">
      <div className="metric-tile-value">{value}</div>
      <div className="metric-tile-label">{label}</div>
    </div>
  )
}
