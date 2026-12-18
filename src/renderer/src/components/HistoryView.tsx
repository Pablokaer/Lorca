import { useEffect, useMemo, useState } from 'react'
import type { HistoryEntry, HistoryHit } from '@shared/types'
import { errMsg, formatUsage, useStore } from '../store'
import { Icon } from './Icon'

export function HistoryView({ initial }: { initial?: string }): JSX.Element {
  const { set, showToast } = useStore.getState()
  const projects = useStore((s) => s.projects)
  const [list, setList] = useState<HistoryEntry[]>([])
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<HistoryHit[] | null>(null)
  const [open, setOpen] = useState<string | null>(initial ?? null)
  const [text, setText] = useState<string>('')
  const [projectFilter, setProjectFilter] = useState('')

  const load = (): void => void window.pod.history.list().then(setList)
  useEffect(load, [])
  useEffect(() => {
    if (!q.trim()) return setHits(null)
    const t = setTimeout(() => window.pod.history.search(q).then(setHits).catch((e) => showToast(errMsg(e))), 250)
    return () => clearTimeout(t)
  }, [q])
  useEffect(() => {
    if (open) window.pod.history.read(open).then(setText)
  }, [open])

  const shown = useMemo(() => {
    const ids = hits ? new Set(hits.map((h) => h.sessionId)) : null
    return list.filter((e) => (!projectFilter || e.projectId === projectFilter) && (!ids || ids.has(e.id)))
  }, [list, hits, projectFilter])

  const entry = list.find((e) => e.id === open)
  const mark = (line: string): JSX.Element => {
    if (!q.trim()) return <>{line}</>
    const i = line.toLowerCase().indexOf(q.trim().toLowerCase())
    if (i < 0) return <>{line}</>
    return (
      <>
        {line.slice(0, i)}
        <mark>{line.slice(i, i + q.trim().length)}</mark>
        {line.slice(i + q.trim().length)}
      </>
    )
  }

  return (
    <div className="compare-view history-view">
      <div className="diff-head">
        <span className="diff-file">History</span>
        <input className="history-search" autoFocus placeholder="Search everything agents printed…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)}>
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <button className="btn small ghost" onClick={() => set({ center: null })}>
          Back to terminal
        </button>
      </div>
      <div className="history-body">
        <ul className="history-list">
          {shown.length === 0 && <li className="muted small pad">{hits ? 'No session printed that.' : 'No sessions yet.'}</li>}
          {shown.map((e) => {
            const own = hits?.filter((h) => h.sessionId === e.id) ?? []
            return (
              <li key={e.id} className={open === e.id ? 'selected' : ''} onClick={() => setOpen(e.id)}>
                <div className="history-title">
                  <b>{e.title}</b>
                  <span className="muted small">{formatUsage(e.usage)}</span>
                </div>
                <div className="muted small">
                  {e.projectName}
                  {e.branch ? ` · ${e.branch}` : ''} · {new Date(e.startedAt).toLocaleString()}
                  {e.endedAt ? ` · ${Math.max(1, Math.round((e.endedAt - e.startedAt) / 60000))} min` : ' · running'}
                </div>
                {own.slice(0, 2).map((h) => (
                  <div key={h.lineNo} className="mono small hit-line">
                    {mark(h.text)}
                  </div>
                ))}
                {own.length > 2 && <div className="muted small">+{own.length - 2} more</div>}
              </li>
            )
          })}
        </ul>
        <div className="history-log">
          {entry ? (
            <>
              <div className="row history-log-head">
                <b>{entry.title}</b>
                <span className="spacer" />
                {!entry.endedAt ? null : (
                  <button
                    className="icon-btn"
                    title="Delete this record"
                    onClick={async () => {
                      await window.pod.history.remove([entry.id])
                      setOpen(null)
                      load()
                    }}
                  >
                    <Icon name="close" />
                  </button>
                )}
              </div>
              <pre className="check-output tall">
                {text
                  ? text.split('\n').map((l, i) => (
                      <div key={i}>{mark(l)}</div>
                    ))
                  : '(nothing recorded)'}
              </pre>
            </>
          ) : (
            <div className="muted pad">Pick a session to read what it printed.</div>
          )}
        </div>
      </div>
    </div>
  )
}
