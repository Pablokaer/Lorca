import { Fragment, useEffect, useState } from 'react'
import { parseUnifiedDiff, type DiffLine } from '@shared/diff'
import { errMsg, sessionForRoot, useStore } from '../store'
import { Icon } from './Icon'

interface LineComment {
  index: number
  text: string
}

function lineRef(l: DiffLine): string {
  if (l.kind === 'del') return `removed line ${l.oldNo}`
  return `line ${l.newNo}`
}

/** Turns line comments into one message for the agent. */
export function formatComments(file: string, lines: DiffLine[], comments: LineComment[]): string {
  const parts = comments
    .sort((a, b) => a.index - b.index)
    .map((c, i) => {
      const l = lines[c.index]
      const code = l.text.trim().slice(0, 120)
      return `(${i + 1}) ${lineRef(l)}${code ? ` \`${code}\`` : ''}: ${c.text.trim()}`
    })
  return `Please address these review comments on ${file}: ${parts.join(' ')}`
}

export function DiffView({ projectId }: { projectId: string }): JSX.Element | null {
  const center = useStore((s) => s.center)
  const sessions = useStore((s) => s.sessions)
  const { set, showToast } = useStore.getState()
  const diff = center?.kind === 'diff' ? center : null
  const [lines, setLines] = useState<DiffLine[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [comments, setComments] = useState<LineComment[]>([])
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState('')

  useEffect(() => {
    if (!diff) return
    setLines(null)
    setError(null)
    setComments([])
    setEditing(null)
    window.pod.git
      .diff(projectId, diff.cwd, diff.file, diff.staged, diff.untracked)
      .then((text) => setLines(parseUnifiedDiff(text)))
      .catch((e) => setError(errMsg(e)))
  }, [diff?.cwd, diff?.file, diff?.staged, diff?.untracked, projectId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && editing === null) set({ center: null })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [set, editing])

  if (!diff) return null
  const target = sessionForRoot(diff.cwd)
  void sessions
  const adds = lines?.filter((l) => l.kind === 'add').length ?? 0
  const dels = lines?.filter((l) => l.kind === 'del').length ?? 0

  const saveComment = (): void => {
    if (editing === null) return
    const text = draft.trim()
    setComments((cs) => [...cs.filter((c) => c.index !== editing), ...(text ? [{ index: editing, text }] : [])])
    setEditing(null)
    setDraft('')
  }

  const sendAll = async (): Promise<void> => {
    if (!lines || !comments.length) return
    if (!target) return showToast('Start an agent in this folder first.')
    try {
      await window.pod.pty.sendText(target.id, formatComments(diff.file, lines, comments))
      showToast(`Sent ${comments.length} comment${comments.length === 1 ? '' : 's'} to ${target.title}`)
      setComments([])
      set({ center: null })
      useStore.getState().setActiveSession(target.projectId, target.id)
    } catch (e) {
      showToast(errMsg(e))
    }
  }

  return (
    <div className="diff-view">
      <div className="diff-head">
        <span className="diff-file">{diff.file}</span>
        <span className="muted small">{diff.untracked ? 'new file' : diff.staged ? 'staged' : 'unstaged'}</span>
        <span className="diff-add">+{adds}</span>
        <span className="diff-del">-{dels}</span>
        <span className="spacer" />
        {comments.length > 0 && (
          <button className="btn small primary" onClick={sendAll} title={target ? `Send to ${target.title}` : 'No agent in this folder'}>
            Send {comments.length} comment{comments.length === 1 ? '' : 's'} to agent
          </button>
        )}
        <button className="btn small ghost" onClick={() => set({ center: null })}>
          Back to terminal <kbd className="kbd-inline">Esc</kbd>
        </button>
        <button className="icon-btn" onClick={() => set({ center: null })} title="Close">
          <Icon name="close" />
        </button>
      </div>
      <div className="muted small diff-hint">Click a line number to leave a comment for the agent.</div>
      <div className="diff-body">
        {error && <div className="error pad">{error}</div>}
        {!lines && !error && <div className="muted pad">Loading…</div>}
        {lines && lines.length === 0 && <div className="muted pad">No differences.</div>}
        {lines && lines.length > 0 && (
          <table className="diff-table">
            <tbody>
              {lines.map((l, i) => {
                if (l.kind === 'meta') return null
                const c = comments.find((x) => x.index === i)
                const commentable = l.kind !== 'hunk'
                return (
                  <Fragment key={i}>
                    <tr className={`dl ${l.kind} ${c ? 'has-comment' : ''}`}>
                      <td
                        className={`ln ${commentable ? 'clickable' : ''}`}
                        onClick={() => {
                          if (!commentable) return
                          setEditing(i)
                          setDraft(c?.text ?? '')
                        }}
                      >
                        {l.oldNo ?? ''}
                      </td>
                      <td
                        className={`ln ${commentable ? 'clickable' : ''}`}
                        onClick={() => {
                          if (!commentable) return
                          setEditing(i)
                          setDraft(c?.text ?? '')
                        }}
                      >
                        {l.newNo ?? ''}
                      </td>
                      <td className="sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ''}</td>
                      <td className="code">{l.text}</td>
                    </tr>
                    {(editing === i || c) && (
                      <tr className="comment-row">
                        <td colSpan={3} />
                        <td>
                          {editing === i ? (
                            <div className="comment-box">
                              <textarea
                                autoFocus
                                rows={2}
                                value={draft}
                                placeholder="What should the agent change here?"
                                onChange={(e) => setDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault()
                                    saveComment()
                                  }
                                  if (e.key === 'Escape') {
                                    e.stopPropagation()
                                    setEditing(null)
                                  }
                                }}
                              />
                              <div className="row">
                                <button className="btn small primary" onClick={saveComment}>
                                  {draft.trim() ? 'Save comment' : 'Remove'}
                                </button>
                                <button className="btn small ghost" onClick={() => setEditing(null)}>
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="comment-saved" onClick={() => (setEditing(i), setDraft(c!.text))}>
                              {c!.text}
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
