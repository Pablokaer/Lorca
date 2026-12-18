import { useCallback, useEffect, useState } from 'react'
import type { CandidateSummary } from '@shared/types'
import { parseUnifiedDiff, type DiffLine } from '@shared/diff'
import { errMsg, useStore } from '../store'
import { Icon } from './Icon'

export function CompareView({ raceId, races }: { raceId: string; races: { id: string; prompt: string }[] }): JSX.Element {
  const status = useStore((s) => s.status)
  const exited = useStore((s) => s.exited)
  const checks = useStore((s) => s.checks)
  const [order, setOrder] = useState<string[]>([])
  const { set, showToast } = useStore.getState()
  const [list, setList] = useState<CandidateSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<{ sessionId: string; file: string } | null>(null)
  const [diff, setDiff] = useState<DiffLine[] | null>(null)
  const race = races.find((r) => r.id === raceId)

  const load = useCallback(() => {
    window.pod.races
      .compare(raceId)
      .then((l) => {
        setList(l)
        setError(null)
        window.pod.raceRank(raceId).then(setOrder).catch(() => undefined)
      })
      .catch((e) => setError(errMsg(e)))
  }, [raceId])
  useEffect(() => {
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [load])

  useEffect(() => {
    if (!open) return setDiff(null)
    setDiff(null)
    window.pod.races
      .diff(raceId, open.sessionId, open.file)
      .then((t) => setDiff(parseUnifiedDiff(t)))
      .catch((e) => setError(errMsg(e)))
  }, [open, raceId])

  const keep = async (c: CandidateSummary): Promise<void> => {
    const others = (list ?? []).filter((x) => x.sessionId !== c.sessionId).length
    if (!confirm(`Keep ${c.title} (${c.branch})? The other ${others} worktree(s) and their uncommitted changes are deleted; their branches are kept.`)) return
    try {
      await window.pod.races.pick(raceId, c.sessionId)
      const st = useStore.getState()
      const session = st.sessions.find((s) => s.id === c.sessionId)
      set({ center: null, rightTab: 'changes' })
      if (session) st.setActiveSession(session.projectId, session.id)
      showToast(`Kept ${c.branch}. Commit its work, then use Merge or Open PR in Changes.`)
    } catch (e) {
      showToast(errMsg(e))
    }
  }

  return (
    <div className="compare-view">
      <div className="diff-head">
        <span className="diff-file">Compare</span>
        <span className="muted small compare-prompt" title={race?.prompt}>
          {race?.prompt}
        </span>
        <span className="spacer" />
        {races.length > 1 && (
          <select value={raceId} onChange={(e) => set({ center: { kind: 'compare', raceId: e.target.value } })}>
            {races.map((r) => (
              <option key={r.id} value={r.id}>
                {r.prompt.slice(0, 50)}
              </option>
            ))}
          </select>
        )}
        <button className="icon-btn" title="Refresh" onClick={load}>
          <Icon name="refresh" />
        </button>
        <button className="btn small ghost" onClick={() => set({ center: null })}>
          Back to terminal
        </button>
        <button
          className="btn small ghost"
          onClick={async () => {
            await window.pod.races.forget(raceId)
            set({ center: null })
          }}
          title="Remove this comparison from the list (worktrees stay)"
        >
          Dismiss
        </button>
      </div>
      {error && <div className="error pad">{error}</div>}
      {!list && !error && <div className="muted pad">Loading…</div>}
      {list && list.length === 0 && <div className="muted pad">The candidates' worktrees are gone.</div>}
      {list && list.length > 0 && (
        <div className="compare-cols" style={{ gridTemplateColumns: `repeat(${list.length}, minmax(220px, 1fr))` }}>
          {[...list].sort((a, b) => (order.indexOf(a.sessionId) + 1 || 99) - (order.indexOf(b.sessionId) + 1 || 99)).map((c, rank) => {
            const st = exited[c.sessionId] !== undefined ? 'exited' : status[c.sessionId]?.state
            const chk = checks[c.sessionId]
            return (
              <div key={c.sessionId} className="candidate">
                <div className="cand-head">
                  <span className={`dot ${st ?? 'idle'}`} />
                  <b>{c.title}</b>
                </div>
                <div className="muted small">{c.branch}</div>
                <div className="row cand-check">
                  {rank === 0 && order.length > 1 && <span className="pill pill-accent">best so far</span>}
                  {chk ? (
                    <span className={`check-pill ${chk.state}`} onClick={() => set({ checkView: c.sessionId })}>
                      {{ running: 'checking', pass: 'checks ok', fail: 'checks failed', error: 'checks error' }[chk.state]}
                    </span>
                  ) : (
                    <span className="muted small">not checked</span>
                  )}
                  <button
                    className="btn small ghost"
                    disabled={exited[c.sessionId] !== undefined || chk?.state === 'running'}
                    onClick={() => window.pod.checks.run(c.sessionId).catch((e) => showToast(errMsg(e)))}
                  >
                    Run checks
                  </button>
                </div>
                <div className="cand-stats">
                  <span className="diff-add">+{c.added}</span> <span className="diff-del">-{c.removed}</span>
                  <span className="muted small">
                    {' '}
                    · {c.files.length} file{c.files.length === 1 ? '' : 's'} · {c.commits.length} commit{c.commits.length === 1 ? '' : 's'}
                  </span>
                </div>
                <ul className="cand-files">
                  {c.files.map((f) => (
                    <li
                      key={f.path}
                      className={open?.sessionId === c.sessionId && open.file === f.path ? 'selected' : ''}
                      onClick={() => setOpen({ sessionId: c.sessionId, file: f.path })}
                    >
                      <span className={`status-letter s-${f.status === 'A' ? 'A' : f.status === 'D' ? 'D' : 'M'}`}>{f.status}</span>
                      <span className="change-name">{f.path}</span>
                      <span className="muted small">
                        +{f.added} -{f.removed}
                      </span>
                    </li>
                  ))}
                  {c.files.length === 0 && <li className="muted small">No changes yet.</li>}
                </ul>
                <button className="btn small primary" disabled={!c.files.length} onClick={() => keep(c)}>
                  Keep this one
                </button>
              </div>
            )
          })}
        </div>
      )}
      {open && (
        <div className="compare-diff">
          <div className="diff-head">
            <span className="diff-file">{open.file}</span>
            <span className="muted small">{list?.find((c) => c.sessionId === open.sessionId)?.title}</span>
            <span className="spacer" />
            <button className="icon-btn" onClick={() => setOpen(null)}>
              <Icon name="close" />
            </button>
          </div>
          <div className="diff-body">
            {!diff ? (
              <div className="muted pad">Loading…</div>
            ) : (
              <table className="diff-table">
                <tbody>
                  {diff.map((l, i) =>
                    l.kind === 'meta' ? null : (
                      <tr key={i} className={`dl ${l.kind}`}>
                        <td className="ln">{l.oldNo ?? ''}</td>
                        <td className="ln">{l.newNo ?? ''}</td>
                        <td className="sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ''}</td>
                        <td className="code">{l.text}</td>
                      </tr>
                    )
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
