import { Fragment, useEffect, useMemo, useState } from 'react'
import type { AgentRun } from '@shared/types'
import { parseUnifiedDiff, sideBySide, type DiffLine } from '@shared/diff'
import { errMsg, formatUsage, useStore } from '../store'
import { TerminalView } from './TerminalView'
import { Icon } from './Icon'

type Action = 'explain' | 'bugs' | 'security' | 'tests' | 'simplify' | 'ask'

interface Comment {
  key: string
  file: string
  ref: string
  code: string
  text: string
}

const ACTIONS: [Action, string, string][] = [
  ['explain', 'Explain', 'Summary, file by file, risks, how to check it'],
  ['bugs', 'Find bugs', 'Only bugs, with file:line and the fix'],
  ['security', 'Security', 'Secrets, injection, unsafe input, auth gaps'],
  ['tests', 'Missing tests', 'Which cases are not tested yet'],
  ['simplify', 'Simplify', 'Clearer or simpler ways to write it']
]

export function CodeReviewView({ projectId }: { projectId: string }): JSX.Element {
  const center = useStore((s) => s.center)
  const allRuns = useStore((s) => s.runs)
  const sessions = useStore((s) => s.sessions)
  const exited = useStore((s) => s.exited)
  const status = useStore((s) => s.status)
  const checks = useStore((s) => s.checks)
  const { set, showToast } = useStore.getState()
  const view = center?.kind === 'codeReview' ? center : null

  const [sessionFilter, setSessionFilter] = useState<string>(view?.sessionId ?? '')
  const [onlyOpen, setOnlyOpen] = useState(false)
  const [runId, setRunId] = useState<string | undefined>(view?.runId)
  const [file, setFile] = useState<string | null>(null)
  const [lines, setLines] = useState<DiffLine[] | null>(null)
  const [mode, setMode] = useState<'split' | 'unified'>('split')
  const [comments, setComments] = useState<Comment[]>([])
  const [editing, setEditing] = useState<{ key: string; ref: string; code: string } | null>(null)
  const [draft, setDraft] = useState('')
  const [commitMsg, setCommitMsg] = useState<string | null>(null)
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const runs = useMemo(
    () => allRuns.filter((r) => r.projectId === projectId && (!sessionFilter || r.sessionId === sessionFilter) && (!onlyOpen || !r.reviewed)),
    [allRuns, projectId, sessionFilter, onlyOpen]
  )
  const run: AgentRun | undefined = allRuns.find((r) => r.id === runId) ?? runs[0]
  const agent = run ? sessions.find((s) => s.id === run.sessionId) : undefined
  const agentAlive = !!agent && exited[agent.id] === undefined
  const reviewer = run ? sessions.find((s) => s.inReview === run.id && exited[s.id] === undefined) : undefined

  // Keep the selection valid when filters change.
  useEffect(() => {
    if (run && run.id !== runId) setRunId(run.id)
  }, [run?.id])
  useEffect(() => {
    setFile(run?.files[0]?.path ?? null)
    setComments([])
    setCommitMsg(null)
  }, [run?.id])
  useEffect(() => {
    if (!run || !file) return setLines(null)
    setLines(null)
    window.pod.runs
      .diff(run.id, file)
      .then((t) => setLines(parseUnifiedDiff(t)))
      .catch((e) => showToast(errMsg(e)))
  }, [run?.id, file])

  // Opened with "explain the last run": start the reviewer right away.
  useEffect(() => {
    if (view?.explain && run && !reviewer) void act('explain')
    if (view?.explain) set({ center: { ...view, explain: false } })
  }, [view?.explain, run?.id])

  const guard = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(label)
    try {
      await fn()
    } catch (e) {
      showToast(errMsg(e))
    } finally {
      setBusy(null)
    }
  }

  const act = (action: Action): Promise<void> =>
    guard(action, async () => {
      if (!run) return
      const info = await window.pod.runs.reviewer(run.id, action, action === 'ask' ? question : undefined)
      useStore.getState().addSession(info, false)
      if (action === 'ask') setQuestion('')
    })

  const sendComments = (): Promise<void> =>
    guard('comments', async () => {
      if (!run || !agentAlive || !agent) throw new Error('The agent that made this run has closed. Copy the comments to another agent instead.')
      const text = `Please address these review comments on your last run: ${comments
        .map((c, i) => `(${i + 1}) ${c.file} ${c.ref}${c.code ? ` \`${c.code.slice(0, 120)}\`` : ''}: ${c.text}`)
        .join(' ')}`
      await window.pod.pty.sendText(agent.id, text)
      setComments([])
      showToast(`Sent ${comments.length} comment${comments.length === 1 ? '' : 's'} to ${agent.title}`)
    })

  const startComment = (l: DiffLine | undefined): void => {
    if (!l || !file) return
    const ref = l.kind === 'del' ? `removed line ${l.oldNo}` : `line ${l.newNo}`
    const key = `${file}:${ref}`
    setEditing({ key, ref, code: l.text.trim() })
    setDraft(comments.find((c) => c.key === key)?.text ?? '')
  }
  const saveComment = (): void => {
    if (!editing || !file) return
    const text = draft.trim()
    setComments((cs) => [...cs.filter((c) => c.key !== editing.key), ...(text ? [{ ...editing, file, text }] : [])])
    setEditing(null)
    setDraft('')
  }
  const commentFor = (l?: DiffLine): Comment | undefined => {
    if (!l || !file) return undefined
    const ref = l.kind === 'del' ? `removed line ${l.oldNo}` : `line ${l.newNo}`
    return comments.find((c) => c.key === `${file}:${ref}`)
  }
  const commentBox = (colSpan: number, l?: DiffLine): JSX.Element | null => {
    const c = commentFor(l)
    const ref = l ? (l.kind === 'del' ? `removed line ${l.oldNo}` : `line ${l.newNo}`) : ''
    const isEditing = editing && file && editing.key === `${file}:${ref}`
    if (!isEditing && !c) return null
    return (
      <tr className="comment-row">
        <td colSpan={colSpan}>
          {isEditing ? (
            <div className="comment-box">
              <textarea
                autoFocus
                rows={2}
                value={draft}
                placeholder="What should change here?"
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), saveComment())
                  if (e.key === 'Escape') (e.stopPropagation(), setEditing(null))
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
            <div className="comment-saved" onClick={() => startComment(l)}>
              {c!.text}
            </div>
          )}
        </td>
      </tr>
    )
  }

  const projectSessions = sessions.filter((s) => s.projectId === projectId && !s.inReview && s.kind === 'agent')
  const fileInfo = run?.files.find((f) => f.path === file)
  const added = run?.files.reduce((a, f) => a + f.added, 0) ?? 0
  const removed = run?.files.reduce((a, f) => a + f.removed, 0) ?? 0
  const check = run ? checks[run.sessionId] : undefined

  return (
    <div className="compare-view code-review">
      <div className="diff-head">
        <span className="diff-file">Code review</span>
        <select value={sessionFilter} onChange={(e) => setSessionFilter(e.target.value)} title="Agent">
          <option value="">All agents</option>
          {projectSessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        <label className="check small inline">
          <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} />
          Only not reviewed
        </label>
        <span className="spacer" />
        <button className="btn small ghost" onClick={() => set({ center: null })}>
          Back to terminal
        </button>
      </div>

      <div className="cr-body">
        <ul className="cr-runs">
          {runs.length === 0 && (
            <li className="muted small pad">
              No runs yet. Each time an agent works on something and changes files, the run appears here with its before and
              after.
            </li>
          )}
          {runs.map((r) => (
            <li key={r.id} className={`${r.id === run?.id ? 'selected' : ''} ${r.reviewed ? 'done' : ''}`} onClick={() => setRunId(r.id)}>
              <div className="cr-run-top">
                <b>{r.sessionTitle}</b>
                <span className="muted small">{new Date(r.endedAt ?? r.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </div>
              {r.prompt && <div className="cr-prompt">{r.prompt}</div>}
              <div className="cr-run-meta">
                <span className="diff-add">+{r.files.reduce((a, f) => a + f.added, 0)}</span>
                <span className="diff-del">-{r.files.reduce((a, f) => a + f.removed, 0)}</span>
                <span className="muted small">
                  {r.files.length} file{r.files.length === 1 ? '' : 's'}
                </span>
                <span className="spacer" />
                {r.outcome && <span className="pill">{r.outcome}</span>}
                {!r.outcome && r.reviewed && <span className="pill pill-accent">reviewed</span>}
                {!r.reviewed && <span className="review-pill static">to review</span>}
              </div>
            </li>
          ))}
        </ul>

        {run ? (
          <div className="cr-main">
            <div className="cr-run-head">
              <div className="cr-title">
                <b>{run.sessionTitle}</b>
                <span className="muted small">
                  {' '}
                  · {new Date(run.startedAt).toLocaleString()} · {Math.max(1, Math.round(((run.endedAt ?? run.startedAt) - run.startedAt) / 1000))}s ·{' '}
                  <span className="diff-add">+{added}</span> <span className="diff-del">-{removed}</span>
                </span>
                {agent && status[agent.id] && <span className="muted small"> · {formatUsage(useStore.getState().usage[agent.id])}</span>}
              </div>
              {run.prompt && <div className="cr-ask">“{run.prompt}”</div>}
              <div className="cr-actions">
                <button className="btn small accent" disabled={!!busy} onClick={() => act('explain')} title="A reviewer agent explains this run, below">
                  Explain this run
                </button>
                <button
                  className="btn small"
                  disabled={!!busy || !comments.length}
                  onClick={sendComments}
                  title={agentAlive ? `Send to ${agent?.title}` : 'The agent has closed'}
                >
                  Send {comments.length || ''} comment{comments.length === 1 ? '' : 's'} to agent
                </button>
                <button
                  className="btn small"
                  disabled={!!busy || !agentAlive}
                  onClick={() => guard('checks', () => window.pod.checks.run(run.sessionId))}
                  title="Run the project's tests and lint in the agent's folder"
                >
                  {check?.state === 'running' ? 'Checking…' : 'Run checks'}
                </button>
                {check && check.state !== 'running' && (
                  <span className={`check-pill ${check.state}`} onClick={() => set({ checkView: run.sessionId })}>
                    {{ pass: 'checks ok', fail: 'checks failed', error: 'checks error', running: '' }[check.state]}
                  </span>
                )}
                <span className="spacer" />
                {!run.outcome && (
                  <>
                    <button className="btn small" disabled={!!busy} onClick={() => setCommitMsg(commitMsg === null ? defaultMessage(run) : null)}>
                      Commit run
                    </button>
                    <button
                      className="btn small danger"
                      disabled={!!busy}
                      onClick={() => {
                        if (!confirm(`Undo this run? Its ${run.files.length} file(s) go back to how they were before it. Later edits to those files are lost too.`)) return
                        void guard('revert', async () => {
                          await window.pod.runs.revert(run.id)
                          showToast('Run undone')
                        })
                      }}
                    >
                      Undo run
                    </button>
                  </>
                )}
                <button className={`btn small ${run.reviewed ? 'ghost' : 'primary'}`} disabled={!!busy} onClick={() => guard('mark', () => window.pod.runs.mark(run.id, !run.reviewed))}>
                  {run.reviewed ? 'Mark not reviewed' : 'Mark reviewed'}
                </button>
                <button
                  className="btn small ghost"
                  disabled={!!busy}
                  onClick={() =>
                    guard('report', async () => {
                      const path = await window.pod.runs.report(run.id)
                      if (path) showToast('Report saved')
                    })
                  }
                >
                  Export report
                </button>
                <button
                  className="icon-btn"
                  title="Delete this run from the list"
                  onClick={() => confirm('Delete this run from the list? The code is not changed.') && guard('remove', () => window.pod.runs.remove(run.id))}
                >
                  <Icon name="close" />
                </button>
              </div>
              {commitMsg !== null && (
                <div className="row cr-commit">
                  <input autoFocus value={commitMsg} onChange={(e) => setCommitMsg(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && commitMsg.trim() && doCommit()} />
                  <button className="btn small primary" disabled={!commitMsg.trim() || !!busy} onClick={doCommit}>
                    Commit {run.files.length} file{run.files.length === 1 ? '' : 's'}
                  </button>
                </div>
              )}
            </div>

            <div className="cr-diff-area">
              <ul className="cr-files">
                {run.files.map((f) => (
                  <li key={f.path} className={f.path === file ? 'selected' : ''} onClick={() => setFile(f.path)} title={f.path}>
                    <span className={`status-letter s-${f.status === 'A' ? 'A' : f.status === 'D' ? 'D' : f.status === 'R' ? 'R' : 'M'}`}>{f.status}</span>
                    <span className="change-name">{f.path}</span>
                    {comments.some((c) => c.file === f.path) && <span className="pill pill-accent">{comments.filter((c) => c.file === f.path).length}</span>}
                  </li>
                ))}
              </ul>
              <div className="cr-diff">
                <div className="cr-diff-head">
                  <span className="mono small">{file}</span>
                  {fileInfo && (
                    <span className="small">
                      <span className="diff-add">+{fileInfo.added}</span> <span className="diff-del">-{fileInfo.removed}</span>
                    </span>
                  )}
                  <span className="spacer" />
                  <span className="muted small">Click a line number to comment</span>
                  <div className="seg">
                    <button className={mode === 'split' ? 'on' : ''} onClick={() => setMode('split')}>
                      Before | After
                    </button>
                    <button className={mode === 'unified' ? 'on' : ''} onClick={() => setMode('unified')}>
                      Unified
                    </button>
                  </div>
                </div>
                <div className="diff-body">
                  {!lines ? (
                    <div className="muted pad">Loading…</div>
                  ) : lines.filter((l) => l.kind !== 'meta').length === 0 ? (
                    <div className="muted pad">No text changes (binary file or only a rename).</div>
                  ) : mode === 'unified' ? (
                    <table className="diff-table">
                      <tbody>
                        {lines.map((l, i) =>
                          l.kind === 'meta' ? null : (
                            <Fragment key={i}>
                              <tr className={`dl ${l.kind} ${commentFor(l) ? 'has-comment' : ''}`}>
                                <td className={`ln ${l.kind !== 'hunk' ? 'clickable' : ''}`} onClick={() => l.kind !== 'hunk' && startComment(l)}>
                                  {l.oldNo ?? ''}
                                </td>
                                <td className={`ln ${l.kind !== 'hunk' ? 'clickable' : ''}`} onClick={() => l.kind !== 'hunk' && startComment(l)}>
                                  {l.newNo ?? ''}
                                </td>
                                <td className="sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ''}</td>
                                <td className="code">{l.text}</td>
                              </tr>
                              {l.kind !== 'hunk' && commentBox(4, l)}
                            </Fragment>
                          )
                        )}
                      </tbody>
                    </table>
                  ) : (
                    <table className="diff-table split">
                      <colgroup>
                        <col className="c-ln" />
                        <col />
                        <col className="c-ln" />
                        <col />
                      </colgroup>
                      <thead>
                        <tr className="split-head">
                          <th colSpan={2}>Before</th>
                          <th colSpan={2}>After</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sideBySide(lines).map((r, i) =>
                          r.kind === 'hunk' ? (
                            <tr key={i} className="dl hunk">
                              <td colSpan={4}>{r.text}</td>
                            </tr>
                          ) : (
                            <Fragment key={i}>
                              <tr className="dl split-row">
                                <td className={`ln clickable ${r.left?.kind === 'del' ? 'del' : ''}`} onClick={() => startComment(r.left)}>
                                  {r.left?.oldNo ?? ''}
                                </td>
                                <td className={`code ${r.left?.kind === 'del' ? 'del-bg' : !r.left ? 'empty' : ''}`}>{r.left?.text ?? ''}</td>
                                <td className={`ln clickable ${r.right?.kind === 'add' ? 'add' : ''}`} onClick={() => startComment(r.right)}>
                                  {r.right?.newNo ?? ''}
                                </td>
                                <td className={`code ${r.right?.kind === 'add' ? 'add-bg' : !r.right ? 'empty' : ''}`}>{r.right?.text ?? ''}</td>
                              </tr>
                              {r.kind === 'ctx' ? commentBox(4, r.right) : (
                                <>
                                  {commentBox(4, r.left)}
                                  {commentBox(4, r.right)}
                                </>
                              )}
                            </Fragment>
                          )
                        )}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>

            <div className={`cr-reviewer ${reviewer ? 'open' : ''}`}>
              <div className="cr-reviewer-head">
                <b>Reviewer agent</b>
                {reviewer && <span className={`dot ${status[reviewer.id]?.state ?? 'idle'}`} />}
                {ACTIONS.map(([a, label, hint]) => (
                  <button key={a} className="btn small" disabled={!!busy} title={hint} onClick={() => act(a)}>
                    {label}
                  </button>
                ))}
                <input
                  className="cr-question"
                  placeholder="Ask about this run…"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && question.trim() && act('ask')}
                />
                <span className="spacer" />
                {reviewer && (
                  <>
                    <button
                      className="btn small primary"
                      disabled={!!busy || !agentAlive}
                      title={agentAlive ? `Send the reviewer's latest answer to ${agent?.title}` : 'The agent has closed'}
                      onClick={() =>
                        guard('answer', async () => {
                          await window.pod.runs.sendAnswer(run.id)
                          showToast(`Sent the review to ${agent?.title}`)
                        })
                      }
                    >
                      Send review to agent
                    </button>
                    <button
                      className="icon-btn"
                      title="Close the reviewer"
                      onClick={() =>
                        guard('close', async () => {
                          await window.pod.pty.kill(reviewer.id)
                          useStore.getState().removeSession(reviewer.id)
                        })
                      }
                    >
                      <Icon name="close" />
                    </button>
                  </>
                )}
              </div>
              {reviewer ? (
                <div className="cr-term">
                  <TerminalView id={reviewer.id} slot="full" focused={false} />
                </div>
              ) : (
                <div className="muted small pad">
                  Pick an action and a reviewer agent opens here to look at this run, without changing any file. You can also just
                  review the diff yourself and leave comments.
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="muted pad">Select a run.</div>
        )}
      </div>
    </div>
  )

  function doCommit(): void {
    if (!run || !commitMsg?.trim()) return
    void guard('commit', async () => {
      const res = await window.pod.runs.commit(run.id, commitMsg)
      setCommitMsg(null)
      showToast(`Committed: ${res.summary}`)
    })
  }
}

function defaultMessage(run: AgentRun): string {
  const p = (run.prompt ?? '').replace(/\s+/g, ' ').trim()
  if (p && !p.startsWith('/')) return `chore: ${p.slice(0, 60).replace(/[.:]+$/, '')}`
  return run.files.length === 1 ? `chore: update ${run.files[0].path}` : `chore: update ${run.files.length} files`
}
