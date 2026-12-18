import { useCallback, useEffect, useState } from 'react'
import type { ChangedFile, RepoStatus, SessionInfo } from '@shared/types'
import { errMsg, useStore, withSecretGuard } from '../store'
import { Icon } from './Icon'

/** Returned by an action the user cancelled: no "done" toast. */
const CANCELLED = Symbol('cancelled')

const LABEL: Record<string, string> = { M: 'M', A: 'A', D: 'D', R: 'R', C: 'C', U: 'U', '?': 'U' }

function letter(f: ChangedFile, staged: boolean): string {
  if (f.untracked) return 'N'
  const c = staged ? f.status[0] : f.status[1]
  return LABEL[c] ?? c
}

export function ChangesPanel(props: {
  projectId: string
  root: string
  session?: SessionInfo
  onCount(n: number): void
}): JSX.Element {
  const { projectId, root, session, onCount } = props
  const center = useStore((s) => s.center)
  const diff = center?.kind === 'diff' ? center : null
  const { set, showToast } = useStore.getState()
  const [st, setSt] = useState<RepoStatus | null>(null)
  const [ahead, setAhead] = useState<string[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [prBase, setPrBase] = useState('main')

  const refresh = useCallback(async () => {
    try {
      const s = await window.pod.git.status(projectId, root)
      setSt(s)
      onCount(s.files.length)
      if (session?.worktree?.base) setAhead(await window.pod.git.ahead(projectId, root, session.worktree.base))
      else setAhead([])
    } catch (e) {
      setError(errMsg(e))
    }
  }, [projectId, root, session, onCount])

  useEffect(() => {
    setSt(null)
    setError(null)
    refresh()
    const unsub = window.pod.fs.onChanged((changed) => {
      if (changed === root) refresh()
    })
    // The index of a worktree lives outside its folder, so poll as well.
    const timer = setInterval(refresh, 3000)
    return () => {
      unsub()
      clearInterval(timer)
    }
  }, [root, refresh])

  const run = async (label: string, fn: () => Promise<unknown>, done?: string): Promise<void> => {
    setBusy(label)
    setError(null)
    try {
      const res = await fn()
      if (done && res !== CANCELLED) showToast(typeof res === 'string' && res ? `${done}: ${res}` : done)
      await refresh()
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(null)
    }
  }

  if (!st) return <div className="muted pad">{error ?? 'Loading…'}</div>
  if (!st.isRepo) return <div className="muted pad">This folder is not a git repository.</div>

  const staged = st.files.filter((f) => f.staged)
  const unstaged = st.files.filter((f) => f.unstaged)

  const open = (f: ChangedFile, isStaged: boolean): void =>
    set({ center: { kind: 'diff', cwd: root, file: f.path, staged: isStaged, untracked: f.untracked }, overlayOpen: false })

  const discard = (files: ChangedFile[]): void => {
    const names = files.length === 1 ? files[0].path : `${files.length} files`
    if (!confirm(`Discard all changes to ${names}? This cannot be undone.`)) return
    run('discard', () =>
      window.pod.git.discard(projectId, root, files.map((f) => ({ path: f.path, untracked: f.untracked })))
    )
  }

  const commit = (): void => {
    if (!staged.length && !unstaged.length) return
    run(
      'commit',
      async () => {
        if (!staged.length) await window.pod.git.stage(projectId, root, unstaged.map((f) => f.path))
        const r = await window.pod.git.commit(projectId, root, message)
        setMessage('')
        return r
      },
      'Committed'
    )
  }

  const row = (f: ChangedFile, isStaged: boolean): JSX.Element => {
    const selected = diff && diff.cwd === root && diff.file === f.path && diff.staged === isStaged
    const name = f.path.replace(/\/$/, '').split('/').pop()
    const dir = f.path.slice(0, f.path.length - (name?.length ?? 0)).replace(/\/$/, '')
    return (
      <li key={`${isStaged}-${f.path}`} className={`change ${selected ? 'selected' : ''}`} onClick={() => open(f, isStaged)} title={f.from ? `${f.from} → ${f.path}` : f.path}>
        <span className="change-name">
          {name}
          {dir && <span className="muted small"> {dir}</span>}
        </span>
        <span className="change-actions">
          {isStaged ? (
            <button className="mini" title="Unstage" onClick={(e) => {
                e.stopPropagation()
                run('unstage', () => window.pod.git.unstage(projectId, root, [f.path]))
              }}>
              −
            </button>
          ) : (
            <>
              <button className="mini" title="Discard changes" onClick={(e) => {
                  e.stopPropagation()
                  discard([f])
                }}>
                ↺
              </button>
              <button className="mini" title="Stage" onClick={(e) => {
                  e.stopPropagation()
                  run('stage', () => window.pod.git.stage(projectId, root, [f.path]))
                }}>
                +
              </button>
            </>
          )}
        </span>
        <span className={`status-letter s-${letter(f, isStaged)}`}>{letter(f, isStaged)}</span>
      </li>
    )
  }

  return (
    <div className="changes">
      <div className="branch-line">
        <span className="branch-name" title={st.upstream ? `tracking ${st.upstream}` : 'no upstream'}>
          {st.branch || 'detached'}
        </span>
        {st.ahead > 0 && <span className="pill">{st.ahead} to push</span>}
        {st.behind > 0 && <span className="pill">{st.behind} behind</span>}
        <span className="spacer" />
        <button className="icon-btn" title="Refresh" onClick={refresh}>
          <Icon name="refresh" />
        </button>
      </div>
      {session?.worktree?.base && (
        <div className="muted small wt-line">
          Worktree from <code>{session.worktree.base}</code> · {ahead.length} commit{ahead.length === 1 ? '' : 's'} ahead
        </div>
      )}

      <div className="commit-box">
        <textarea
          placeholder={staged.length ? 'Commit message' : 'Commit message (stages everything)'}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) commit()
          }}
          rows={3}
        />
        <div className="row">
          <button
            className="btn primary small grow"
            disabled={!!busy || !message.trim() || (!staged.length && !unstaged.length)}
            onClick={commit}
          >
            {busy === 'commit' ? 'Committing…' : staged.length ? `Commit ${staged.length} staged` : 'Commit all'}
          </button>
          <button
            className="btn small"
            disabled={!!busy}
            onClick={() =>
              run('push', async () => (await withSecretGuard((force) => window.pod.git.push(projectId, root, force))) ?? CANCELLED, 'Pushed')
            }
            title={st.upstream ? `Push to ${st.upstream}` : 'Push and set upstream'}
          >
            {busy === 'push' ? 'Pushing…' : 'Push'}
          </button>
        </div>
      </div>
      <div className="row pad-x ship-row">
        {session?.worktree && (
          <button
            className="btn small grow"
            disabled={!!busy}
            title={`Merge ${st.branch} into ${session.worktree.base || 'the main checkout'} (merge commit)`}
            onClick={() => {
              const base = session.worktree?.base ?? ''
              if (!confirm(`Merge ${st.branch} into ${base || 'the main checkout'}? Only committed work is merged.`)) return
              run('merge', () => window.pod.worktrees.merge(projectId, root, base), 'Merged')
            }}
          >
            {busy === 'merge' ? 'Merging…' : `Merge into ${session.worktree.base || 'base'}`}
          </button>
        )}
        <button
          className="btn small grow"
          disabled={!!busy || (!session?.worktree && !prBase)}
          title="Push this branch and open a pull request"
          onClick={() =>
            run('pr', async () => {
              const res = await withSecretGuard((force) => window.pod.git.pr(projectId, root, session?.worktree?.base || prBase, force))
              if (!res) return CANCELLED
              if (res.created) window.pod.openExternal(res.url)
              return res.created ? res.url : 'opened the PR page in your browser'
            }, 'Pull request')
          }
        >
          {busy === 'pr' ? 'Opening…' : 'Open PR'}
        </button>
        {!session?.worktree && (
          <input className="base-input" value={prBase} onChange={(e) => setPrBase(e.target.value)} title="Target branch" placeholder="into…" />
        )}
      </div>
      {error && <div className="error small pad-x">{error}</div>}

      <div className="change-lists">
        {staged.length > 0 && (
          <div className="change-group">
            <div className="group-head">
              <span>Staged</span>
              <span className="badge">{staged.length}</span>
              <span className="spacer" />
              <button className="mini" title="Unstage all" onClick={() => run('unstage', () => window.pod.git.unstage(projectId, root, staged.map((f) => f.path)))}>
                −
              </button>
            </div>
            <ul>{staged.map((f) => row(f, true))}</ul>
          </div>
        )}
        <div className="change-group">
          <div className="group-head">
            <span>Changes</span>
            <span className="badge">{unstaged.length}</span>
            <span className="spacer" />
            {unstaged.length > 0 && (
              <>
                <button className="mini" title="Discard all" onClick={() => discard(unstaged)}>
                  ↺
                </button>
                <button className="mini" title="Stage all" onClick={() => run('stage', () => window.pod.git.stage(projectId, root, unstaged.map((f) => f.path)))}>
                  +
                </button>
              </>
            )}
          </div>
          {unstaged.length === 0 ? <div className="muted small pad">Working tree clean.</div> : <ul>{unstaged.map((f) => row(f, false))}</ul>}
        </div>
      </div>
    </div>
  )
}
