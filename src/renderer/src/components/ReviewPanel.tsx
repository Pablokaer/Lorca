import { useCallback, useEffect, useState } from 'react'
import type { PullRequestInfo, ReviewComment } from '@shared/types'
import { errMsg, sessionForRoot, useStore } from '../store'
import { Icon } from './Icon'

function messageFor(c: ReviewComment): string {
  const where = c.path ? ` on ${c.path}${c.line ? `:${c.line}` : ''}` : ''
  return `Address this pull request review comment from ${c.author}${where}: ${c.body.replace(/\s+/g, ' ').trim()}`
}

/** Review comments on the pull request for the active branch, sendable to the agent. */
export function ReviewPanel({ projectId, root }: { projectId: string; root: string }): JSX.Element {
  const { showToast, set } = useStore.getState()
  const [pr, setPr] = useState<PullRequestInfo | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [showResolved, setShowResolved] = useState(false)

  const load = useCallback(async () => {
    try {
      setPr(await window.pod.forge.review(projectId, root))
      setError(null)
    } catch (e) {
      setError(errMsg(e))
    }
  }, [projectId, root])
  useEffect(() => {
    setPr(undefined)
    void load()
  }, [load])

  const sendTo = async (comments: ReviewComment[]): Promise<void> => {
    const target = sessionForRoot(root)
    if (!target) return showToast('Start an agent on this branch first.')
    const text =
      comments.length === 1
        ? messageFor(comments[0])
        : `Address these ${comments.length} pull request review comments: ${comments.map((c, i) => `(${i + 1}) ${messageFor(c)}`).join(' ')}`
    try {
      await window.pod.pty.sendText(target.id, text)
      useStore.getState().setActiveSession(target.projectId, target.id)
      set({ center: null })
      showToast(`Sent ${comments.length} comment${comments.length === 1 ? '' : 's'} to ${target.title}`)
    } catch (e) {
      showToast(errMsg(e))
    }
  }

  const open = (c: ReviewComment): void => {
    if (!c.path) return
    set({ center: { kind: 'editor', path: `${root}/${c.path}` } })
  }

  if (error)
    return (
      <div className="pad small">
        <div className="error">{error}</div>
        <button className="btn small" style={{ marginTop: 8 }} onClick={() => void load()}>
          Try again
        </button>
      </div>
    )
  if (pr === undefined) return <div className="muted pad small">Looking for a pull request…</div>
  if (pr === null)
    return (
      <div className="pad small muted">
        No open pull request for this branch. Use <b>Open PR</b> in Changes to create one.
      </div>
    )

  const unresolved = pr.comments.filter((c) => !c.resolved)
  const shown = showResolved ? pr.comments : unresolved
  return (
    <div className="panel-col">
      <div className="branch-line">
        <span className="branch-name" title={pr.title}>
          #{pr.number} {pr.title}
        </span>
        <span className="spacer" />
        <button className="icon-btn" title="Refresh" onClick={() => void load()}>
          <Icon name="refresh" />
        </button>
      </div>
      <div className="row pad-x" style={{ gap: 6, marginBottom: 6 }}>
        <button className="btn small ghost" onClick={() => window.pod.openExternal(pr.url)}>
          Open PR
        </button>
        <button className="btn small primary grow" disabled={!unresolved.length} onClick={() => sendTo(unresolved)}>
          Send {unresolved.length} open comment{unresolved.length === 1 ? '' : 's'} to agent
        </button>
      </div>
      <label className="check small pad-x">
        <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
        Show resolved
      </label>
      <ul className="review-list">
        {shown.length === 0 && <li className="muted small pad">No open comments.</li>}
        {shown.map((c) => (
          <li key={c.id} className={`review-item ${c.resolved ? 'resolved' : ''}`}>
            <div className="review-top">
              <b>{c.author}</b>
              {c.path && (
                <span className="review-path" onClick={() => open(c)} title="Open in editor">
                  {c.path}
                  {c.line ? `:${c.line}` : ''}
                </span>
              )}
            </div>
            <div className="review-body">{c.body}</div>
            <div className="row">
              <span className="spacer" />
              {c.url && (
                <button className="btn small ghost" onClick={() => window.pod.openExternal(c.url!)}>
                  View
                </button>
              )}
              <button className="btn small" onClick={() => sendTo([c])}>
                Send to agent
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
