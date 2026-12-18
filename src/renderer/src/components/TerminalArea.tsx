import { useEffect, useState } from 'react'
import type { SessionInfo, WorktreeInfo } from '@shared/types'
import { errMsg, formatTokens, formatUsage, useActiveRoot, useStore } from '../store'
import { unregisterTerminal, wireLayoutPersistence, wireSessionEvents } from '../terminals'
import { TerminalView, type Slot } from './TerminalView'
import { ShortcutOverlay } from './ShortcutOverlay'
import { DiffView } from './DiffView'
import { EditorView } from './EditorView'
import { CompareView } from './CompareView'
import { RaceDialog } from './RaceDialog'
import { HistoryView } from './HistoryView'
import { CodeReviewView } from './CodeReviewView'
import { SecurityView } from './SecurityView'
import { SearchPanel } from './SearchPanel'
import { MetricsView } from './MetricsView'
import { ContextPanel } from './ContextPanel'
import { ActivityView } from './ActivityView'
import { McpView } from './McpView'
import { togglePanel } from '../keys'
import { getTerminal } from '../terminals'
import { Icon } from './Icon'

const STATE_LABEL: Record<string, string> = {
  starting: 'Starting',
  working: 'Working',
  waiting: 'Needs your input',
  done: 'Finished',
  idle: 'Ready',
  exited: 'Closed',
  stopped: 'Stopped - press to restart'
}

/** A compact model label for a tab, e.g. "claude-opus-4-8" -> "opus". */
function shortModel(model: string): string {
  const m = model.toLowerCase()
  for (const fam of ['opus', 'sonnet', 'haiku', 'gpt', 'gemini', 'o1', 'o3']) if (m.includes(fam)) return fam
  return model.length > 10 ? `${model.slice(0, 10)}…` : model
}

export function TerminalArea(): JSX.Element {
  const project = useStore((s) => s.projects.find((p) => p.id === s.selectedProjectId) ?? null)
  const sessions = useStore((s) => s.sessions)
  const activeSession = useStore((s) => s.activeSession)
  const split = useStore((s) => s.split)
  const previewSession = useStore((s) => s.previewSession)
  const status = useStore((s) => s.status)
  const usage = useStore((s) => s.usage)
  const chain = useStore((s) => s.chain)
  const checks = useStore((s) => s.checks)
  const exited = useStore((s) => s.exited)
  const unread = useStore((s) => s.unread)
  const settings = useStore((s) => s.settings)
  const overlayOpen = useStore((s) => s.overlayOpen)
  const center = useStore((s) => s.center)
  const raceOpen = useStore((s) => s.raceOpen)
  const root = useActiveRoot()
  const { setActiveSession, set, showToast } = useStore.getState()
  const [menuOpen, setMenuOpen] = useState(false)
  const [closing, setClosing] = useState<SessionInfo | null>(null)
  const [runSetup, setRunSetup] = useState<{ cwd: string; command: string } | null>(null)
  const [races, setRaces] = useState<{ id: string; prompt: string }[]>([])
  const [renaming, setRenaming] = useState<string | null>(null)
  const findOpen = useStore((s) => s.findOpen)
  const leftHidden = useStore((s) => s.leftHidden)
  const rightHidden = useStore((s) => s.rightHidden)
  const rename = async (id: string, title: string): Promise<void> => {
    setRenaming(null)
    if (title.trim()) await window.pod.sessions.rename(id, title.trim()).catch((e) => showToast(errMsg(e)))
  }

  useEffect(() => {
    wireSessionEvents()
    wireLayoutPersistence()
  }, [])
  useEffect(() => {
    if (project) window.pod.races.list(project.id).then(setRaces).catch(() => setRaces([]))
  }, [project?.id, sessions.length, center])

  // Reviewers that live inside the code review screen have no tab.
  const own = project ? sessions.filter((s) => s.projectId === project.id && !s.inReview && s.kind !== 'security') : []
  const runs = useStore((s) => s.runs)
  const activeId = project ? activeSession[project.id] : undefined
  const active = own.find((s) => s.id === activeId)
  const pair = project ? split[project.id] : undefined
  const preview = project ? own.find((s) => s.id === previewSession[project.id]) : undefined
  const runWithUrl = own.find((s) => s.kind === 'run' && s.previewUrl && exited[s.id] === undefined)

  const close = async (s: SessionInfo): Promise<void> => {
    if (s.worktree && !s.raceId) return setClosing(s)
    await window.pod.pty.kill(s.id)
    unregisterTerminal(s.id)
    useStore.getState().removeSession(s.id)
  }

  const toggleSplit = (): void => {
    if (!project || !active) return
    if (pair) return set({ split: { ...split, [project.id]: undefined } })
    const other = own.find((s) => s.id !== active.id)
    if (!other) return showToast('Open a second terminal to split the view.')
    set({ split: { ...split, [project.id]: { left: active.id, right: other.id } } })
  }

  const startRun = async (): Promise<void> => {
    if (!project || !root) return
    const configured = project.runCommand
    const detected = configured ?? (await window.pod.projects.detectRun(project.id, root.root).catch(() => null))
    if (!configured) return setRunSetup({ cwd: root.root, command: detected ?? '' })
    try {
      useStore.getState().addSession(await window.pod.run.start(project.id, root.root))
    } catch (e) {
      showToast(errMsg(e))
    }
  }

  if (!project) {
    return (
      <div className="empty-center">
        <h1>Welcome to Lorca</h1>
        <p>Clone a repository or open a local folder from the left sidebar to get started.</p>
        <p className="muted">
          Tip: press <kbd>{window.pod.platform === 'darwin' ? '⌘' : 'Ctrl'}</kbd>+<kbd>K</kbd> inside a terminal to open the
          skill shortcuts.
        </p>
      </div>
    )
  }

  const agents = settings ? Object.entries(settings.agents) : []
  const slotOf = (s: SessionInfo): Slot => {
    if (s.projectId !== project.id || center) return 'hidden'
    if (pair) return s.id === pair.left ? 'left' : s.id === pair.right ? 'right' : 'hidden'
    return s.id === activeId ? 'full' : 'hidden'
  }
  const activeStatus = active ? status[active.id] : undefined
  const activeChain = active ? chain[active.id] : undefined

  return (
    <div className="terminal-area">
      {project.hasOwnActions && !project.trusted && (
        <div className="trust-banner">
          <span>
            <b>{project.name}</b> ships its own Lorca/Claude actions (shortcuts, commands or skills). They are hidden, and
            Autopilot and schedules are off, until you trust this project.
          </span>
          <span className="spacer" />
          <button className="btn small ghost" onClick={() => window.pod.fs.reveal(project.id, project.path)}>
            Review the files
          </button>
          <button
            className="btn small primary"
            onClick={() => {
              if (confirm(`Trust ${project.name}? Lorca will load this repository's own actions and allow unattended automation (Autopilot, schedules). Only do this for code you trust.`))
                window.pod.projects.setTrust(project.id, true).then(() => useStore.getState().loadProjects())
            }}
          >
            Trust this project
          </button>
        </div>
      )}
      {active?.stopped && (
        <div className="trust-banner">
          <span>
            <b>{active.title}</b> stopped while Lorca was closed (its process was ended, e.g. by a reboot). The output below is
            restored. Start a new shell in the same folder to keep working - then re-run your agent.
          </span>
          <span className="spacer" />
          <button className="btn small primary" onClick={() => window.pod.pty.revive(active.id)}>
            Start a new shell
          </button>
        </div>
      )}
      <div className="tabs">
        <button className="icon-btn panel-toggle" title={leftHidden ? 'Show projects (Ctrl Shift B)' : 'Hide projects (Ctrl Shift B)'} onClick={() => togglePanel('left')}>
          <Icon name={leftHidden ? 'chevron-right' : 'chevron-left'} />
        </button>
        <div className="tab-strip">
          {own.map((s) => {
            const st = s.stopped ? 'stopped' : exited[s.id] !== undefined ? 'exited' : (status[s.id]?.state ?? 'idle')
            const u = usage[s.id]
            return (
              <div
                key={s.id}
                className={`tab ${s.id === activeId ? 'active' : ''} ${unread[s.id] ? 'unread' : ''} ${s.stopped ? 'stopped' : ''}`}
                onClick={() => setActiveSession(project.id, s.id)}
                title={[
                  s.worktree ? `${s.worktree.branch}\n${s.cwd}` : s.cwd,
                  STATE_LABEL[st] ?? st,
                  status[s.id]?.message,
                  u?.turns ? `${formatTokens(u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens)} in · ${formatTokens(u.outputTokens)} out${u.costUsd !== undefined ? ` · ~$${u.costUsd.toFixed(2)}` : ''}` : '',
                  s.persistent ? 'Keeps running when Lorca closes' : ''
                ]
                  .filter(Boolean)
                  .join('\n')}
              >
                <span className={`dot ${st === 'done' && !unread[s.id] ? 'idle' : st}`} />
                {s.kind === 'run' && <span className="branch-tag run">run</span>}
                {s.worktree && <span className="branch-tag">{s.raceId ? 'race' : 'wt'}</span>}
                {s.model && <span className="branch-tag model" title={`Model: ${s.model}`}>{shortModel(s.model)}</span>}
                {s.testStatus && <span className={`branch-tag test ${s.testStatus}`} title={`Tests: ${s.testStatus}`}>{s.testStatus === 'running' ? '…' : s.testStatus === 'pass' ? 'OK' : 'FAIL'}</span>}
                {renaming === s.id ? (
                  <input
                    className="tab-rename"
                    autoFocus
                    defaultValue={s.title}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void rename(s.id, (e.target as HTMLInputElement).value)
                      if (e.key === 'Escape') setRenaming(null)
                    }}
                    onBlur={(e) => void rename(s.id, e.target.value)}
                  />
                ) : (
                  <span className="tab-title" onDoubleClick={(e) => (e.stopPropagation(), setRenaming(s.id))} title="Double-click to rename">
                    {s.title}
                  </span>
                )}
                {chain[s.id] && (
                  <span className="pill">
                    {chain[s.id]!.step}/{chain[s.id]!.total}
                  </span>
                )}
                {formatUsage(u) && <span className="tab-cost">{formatUsage(u)}</span>}
                {s.overBudget && <span className="pill pill-danger">limit</span>}
                {(() => {
                  const n = runs.filter((r) => r.sessionId === s.id && !r.reviewed).length
                  return n ? (
                    <span
                      className="review-pill"
                      title="Runs waiting for code review: click to review"
                      onClick={(e) => {
                        e.stopPropagation()
                        set({ center: { kind: 'codeReview', sessionId: s.id } })
                      }}
                    >
                      review {n}
                    </span>
                  ) : null
                })()}
                {checks[s.id] && (
                  <span
                    className={`check-pill ${checks[s.id]!.state}`}
                    title="Project checks: click for the output"
                    onClick={(e) => {
                      e.stopPropagation()
                      set({ checkView: s.id })
                    }}
                  >
                    {{ running: 'checking', pass: 'checks ok', fail: 'checks failed', error: 'checks error' }[checks[s.id]!.state]}
                  </span>
                )}
                <button
                  className="icon-btn"
                  title="Close"
                  onClick={(e) => {
                    e.stopPropagation()
                    close(s)
                  }}
                >
                  <Icon name="close" />
                </button>
              </div>
            )
          })}
        </div>
        <div className="new-tab">
          <button className="btn small" onClick={() => setMenuOpen((o) => !o)} disabled={project.missing}>
            New agent
          </button>
          {menuOpen && <NewAgentMenu projectId={project.id} onDone={() => setMenuOpen(false)} />}
        </div>
        <div className="spacer" />
        <div className="toolbar">
          <button className="btn small ghost" disabled={project.missing} onClick={() => set({ raceOpen: true })} title="Give one task to several agents and compare">
            Race
          </button>
          {races.length > 0 && (
            <button
              className={`btn small ghost ${center?.kind === 'compare' ? 'on' : ''}`}
              onClick={() =>
                set({ center: center?.kind === 'compare' ? null : { kind: 'compare', raceId: races[races.length - 1].id } })
              }
              title={races[races.length - 1].prompt}
            >
              Compare
            </button>
          )}
          <button className="btn small ghost" disabled={project.missing || !root} onClick={startRun} title="Start the app (dev server)">
            Run
          </button>
          {runWithUrl && (
            <button
              className={`btn small ghost ${preview ? 'on' : ''}`}
              onClick={() => set({ previewSession: { ...useStore.getState().previewSession, [project.id]: preview ? undefined : runWithUrl.id } })}
            >
              Preview
            </button>
          )}
          <button className={`btn small ghost ${pair ? 'on' : ''}`} disabled={own.length < 2 && !pair} onClick={toggleSplit}>
            Split
          </button>
          <button
            className={`btn small ghost ${center?.kind === 'codeReview' ? 'on' : ''}`}
            title="Review what each agent run changed, before and after (Ctrl Shift D)"
            onClick={() => set({ center: center?.kind === 'codeReview' ? null : { kind: 'codeReview', sessionId: active?.id } })}
          >
            Code review
          </button>
          <button
            className={`btn small ghost ${center?.kind === 'security' ? 'on' : ''}`}
            title="Security review of this project (Ctrl Shift S)"
            onClick={() => set({ center: center?.kind === 'security' ? null : { kind: 'security' } })}
          >
            Security
          </button>
          <button
            className="btn small ghost"
            disabled={!active || active.kind !== 'agent' || !!active.reviewOf || exited[active.id] !== undefined}
            title="Ask a second agent to review this agent's changes; its review is sent back here"
            onClick={() =>
              active &&
              window.pod.review
                .start(active.id)
                .then((r) => {
                  useStore.getState().addSession(r, false)
                  showToast('A second agent is reviewing. Its review will be sent to this agent.')
                })
                .catch((e) => showToast(errMsg(e)))
            }
          >
            Review
          </button>
          <button
            className="btn small ghost"
            disabled={!active || active.kind !== 'agent' || exited[active.id] !== undefined}
            title="Run the project's tests and lint in this agent's folder"
            onClick={() =>
              active &&
              window.pod.checks
                .run(active.id)
                .then(() => undefined)
                .catch((e) => showToast(errMsg(e)))
            }
          >
            Check
          </button>
          <button
            className="btn small accent"
            disabled={!active || exited[active.id] !== undefined}
            onClick={() => set({ overlayOpen: !overlayOpen })}
            title="Skill shortcuts"
          >
            Shortcuts <kbd className="kbd-inline">{window.pod.platform === 'darwin' ? '⌘K' : 'Ctrl K'}</kbd>
          </button>
          <button className="icon-btn panel-toggle" title={rightHidden ? 'Show files and changes (Ctrl Shift L)' : 'Hide files and changes (Ctrl Shift L)'} onClick={() => togglePanel('right')}>
            <Icon name={rightHidden ? 'chevron-left' : 'chevron-right'} />
          </button>
        </div>
      </div>

      {active && (activeStatus?.state === 'waiting' || activeChain) && (
        <div className={`status-bar ${activeStatus?.state === 'waiting' ? 'waiting' : ''}`}>
          {activeStatus?.state === 'waiting' && <span>{activeStatus.message || 'The agent is waiting for your input.'}</span>}
          {activeChain && (
            <>
              <span>
                {activeChain.label}: step {activeChain.step} of {activeChain.total} · {activeChain.stepLabel}
              </span>
              <button className="btn small ghost" onClick={() => window.pod.chains.cancel(active.id)}>
                Stop routine
              </button>
            </>
          )}
        </div>
      )}

      <div className="center-body">
        <div className="terminal-stack">
          {sessions
            .filter((s) => !s.inReview && s.kind !== 'security')
            .map((s) => (
              <TerminalView key={s.id} id={s.id} slot={slotOf(s)} focused={s.id === activeId} />
            ))}
          {own.length === 0 && !center && (
            <div className="empty-center">
              <h2>{project.name}</h2>
              <p className="muted">{project.path}</p>
              {project.missing ? (
                <p className="error">This folder no longer exists.</p>
              ) : (
                <QuickStart projectId={project.id} agents={agents.map(([k, a]) => [k, a.label])} />
              )}
            </div>
          )}
          {center?.kind === 'diff' && <DiffView projectId={project.id} />}
          {center?.kind === 'editor' && <EditorView projectId={project.id} path={center.path} />}
          {center?.kind === 'compare' && <CompareView raceId={center.raceId} races={races} />}
          {center?.kind === 'history' && <HistoryView initial={center.sessionId} />}
          {center?.kind === 'codeReview' && <CodeReviewView projectId={project.id} />}
          {center?.kind === 'security' && <SecurityView projectId={project.id} />}
          {center?.kind === 'search' && <SearchPanel projectId={project.id} />}
          {center?.kind === 'metrics' && <MetricsView projectId={project.id} />}
          {center?.kind === 'context' && <ContextPanel projectId={project.id} />}
          {center?.kind === 'activity' && <ActivityView projectId={project.id} />}
          {center?.kind === 'mcp' && <McpView projectId={project.id} />}
          {findOpen && active && !center && <FindBar sessionId={active.id} />}
          {overlayOpen && active && exited[active.id] === undefined && !center && (
            <ShortcutOverlay session={active} projectId={project.id} />
          )}
        </div>
        {preview?.previewUrl && <PreviewPane url={preview.previewUrl} onClose={() => set({ previewSession: { ...useStore.getState().previewSession, [project.id]: undefined } })} />}
      </div>
      {closing && <CloseWorktreeDialog session={closing} onDone={() => setClosing(null)} />}
      {raceOpen && <RaceDialog projectId={project.id} />}
      {runSetup && (
        <RunSetupDialog
          projectId={project.id}
          cwd={runSetup.cwd}
          initial={runSetup.command}
          onDone={() => setRunSetup(null)}
        />
      )}
    </div>
  )
}

function PreviewPane({ url, onClose }: { url: string; onClose: () => void }): JSX.Element {
  const [key, setKey] = useState(0)
  return (
    <div className="preview-pane">
      <div className="preview-head">
        <span className="muted small preview-url">{url}</span>
        <span className="spacer" />
        <button className="icon-btn" title="Reload" onClick={() => setKey((k) => k + 1)}>
          <Icon name="refresh" />
        </button>
        <button className="btn small ghost" onClick={() => window.pod.openExternal(url)}>
          Open in browser
        </button>
        <button className="icon-btn" title="Close preview" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <iframe key={key} src={url} title="App preview" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals" />
    </div>
  )
}

function RunSetupDialog(props: { projectId: string; cwd: string; initial: string; onDone: () => void }): JSX.Element {
  const [command, setCommand] = useState(props.initial)
  const [error, setError] = useState<string | null>(null)
  const go = async (): Promise<void> => {
    try {
      await window.pod.projects.update(props.projectId, { runCommand: command })
      await useStore.getState().loadProjects()
      useStore.getState().addSession(await window.pod.run.start(props.projectId, props.cwd))
      props.onDone()
    } catch (e) {
      setError(errMsg(e))
    }
  }
  return (
    <div className="modal-backdrop" onMouseDown={props.onDone}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Run this project</h2>
        <p className="muted small">
          Lorca runs this command in a new tab and opens the first localhost address it prints in the preview. <code>$PORT</code> is
          replaced with a free port, which is also set as the PORT variable. Lorca remembers the command for this project.
        </p>
        <label>
          Command
          <input autoFocus value={command} placeholder="npm run dev" onChange={(e) => setCommand(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && command.trim() && go()} />
        </label>
        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <button className="btn ghost" onClick={props.onDone}>
            Cancel
          </button>
          <button className="btn primary" disabled={!command.trim()} onClick={go}>
            Run
          </button>
        </div>
      </div>
    </div>
  )
}

async function startAgent(projectId: string, agent: string, opts?: { worktree?: 'new' | string; name?: string }): Promise<boolean> {
  const st = useStore.getState()
  try {
    const info = await window.pod.pty.create(projectId, agent, opts)
    useStore.getState().addSession(info)
    if (info.worktree && opts?.worktree === 'new') st.showToast(`Created branch ${info.worktree.branch} in its own worktree`)
    return true
  } catch (e) {
    st.showToast(errMsg(e))
    return false
  }
}

/** Which agent commands exist on this machine; refreshed when settings change. */
function useAvailability(): Record<string, boolean> {
  const settings = useStore((st) => st.settings)
  const [avail, setAvail] = useState<Record<string, boolean>>({})
  useEffect(() => {
    window.pod.ui.agentsAvailable().then(setAvail).catch(() => setAvail({}))
  }, [settings])
  return avail
}

function missingHint(label: string, command: string | undefined): void {
  useStore.getState().showToast(`${label} ("${(command ?? '').split(' ')[0]}") was not found on this computer. Install it, or fix its command in Settings → Agents.`)
}

function QuickStart({ projectId, agents }: { projectId: string; agents: [string, string][] }): JSX.Element {
  const worktreeByDefault = useStore((s) => s.settings?.worktreeByDefault ?? false)
  const settings = useStore((s) => s.settings)
  const avail = useAvailability()
  const [inWorktree, setInWorktree] = useState(worktreeByDefault)
  return (
    <>
      <div className="start-grid">
        {agents.map(([key, label]) => (
          <button
            key={key}
            className={`btn start ${avail[key] === false ? 'missing' : ''}`}
            title={avail[key] === false ? 'Not found on this computer' : undefined}
            onClick={() =>
              avail[key] === false
                ? missingHint(label, settings?.agents[key]?.command)
                : startAgent(projectId, key, inWorktree ? { worktree: 'new' } : undefined)
            }
          >
            {label}
            {avail[key] === false && <span className="muted small"> · not found</span>}
          </button>
        ))}
      </div>
      <label className="check small center-check">
        <input type="checkbox" checked={inWorktree} onChange={(e) => setInWorktree(e.target.checked)} />
        Run on a new branch in its own worktree
      </label>
    </>
  )
}

function NewAgentMenu({ projectId, onDone }: { projectId: string; onDone: () => void }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const [inWorktree, setInWorktree] = useState(settings?.worktreeByDefault ?? false)
  const [name, setName] = useState('')
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([])
  const [busy, setBusy] = useState(false)
  const agents = settings ? Object.entries(settings.agents) : []
  const avail = useAvailability()

  useEffect(() => {
    window.pod.worktrees.list(projectId).then(setWorktrees).catch(() => setWorktrees([]))
  }, [projectId])

  const go = async (agent: string, worktree?: string): Promise<void> => {
    setBusy(true)
    const opts = worktree ? { worktree } : inWorktree ? { worktree: 'new' as const, name: name.trim() || undefined } : undefined
    if (await startAgent(projectId, agent, opts)) onDone()
    setBusy(false)
  }

  return (
    <>
      <div className="click-catcher" onMouseDown={onDone} />
      <div className="menu wide-menu">
        <div className="menu-section">
          <label className="check small">
            <input type="checkbox" checked={inWorktree} onChange={(e) => setInWorktree(e.target.checked)} />
            New branch in its own worktree
          </label>
          {inWorktree && (
            <input className="menu-input" placeholder="Branch name (optional), e.g. fix-login" value={name} onChange={(e) => setName(e.target.value)} />
          )}
        </div>
        {agents.map(([key, a]) => (
          <div
            key={key}
            className={`menu-item ${busy ? 'disabled' : ''} ${avail[key] === false ? 'missing' : ''}`}
            onClick={() => (avail[key] === false ? missingHint(a.label, a.command) : !busy && go(key))}
          >
            {a.label}
            <span className="muted">{avail[key] === false ? 'not found' : a.command || 'plain shell'}</span>
          </div>
        ))}
        {worktrees.length > 0 && (
          <>
            <div className="menu-heading">Open in an existing worktree</div>
            {worktrees.map((w) => (
              <div
                key={w.path}
                className={`menu-item ${busy ? 'disabled' : ''}`}
                onClick={() => !busy && go(settings?.defaultAgent ?? 'shell', w.path)}
                title={w.path}
              >
                {w.branch}
                <span className="muted">{settings?.agents[settings.defaultAgent]?.label}</span>
              </div>
            ))}
          </>
        )}
      </div>
    </>
  )
}

function CloseWorktreeDialog({ session, onDone }: { session: SessionInfo; onDone: () => void }): JSX.Element {
  const [dirty, setDirty] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { showToast, removeSession } = useStore.getState()

  useEffect(() => {
    window.pod.git
      .status(session.projectId, session.cwd)
      .then((st) => setDirty(st.files.length))
      .catch(() => setDirty(0))
  }, [session])

  const finish = async (remove: boolean): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await window.pod.pty.kill(session.id)
      unregisterTerminal(session.id)
      removeSession(session.id)
      if (remove) {
        await window.pod.worktrees.remove(session.projectId, session.cwd, (dirty ?? 0) > 0)
        showToast(`Removed the worktree. Branch ${session.worktree?.branch} is kept.`)
      }
      onDone()
    } catch (e) {
      setError(errMsg(e))
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={() => !busy && onDone()}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Close {session.title}</h2>
        <p>
          This agent runs on branch <code>{session.worktree?.branch}</code> in its own folder.
        </p>
        {dirty === null ? (
          <p className="muted">Checking for uncommitted changes…</p>
        ) : dirty > 0 ? (
          <p className="warn">
            It has {dirty} uncommitted change{dirty === 1 ? '' : 's'}. Removing the worktree deletes them.
          </p>
        ) : (
          <p className="muted">No uncommitted changes. Committed work stays on the branch either way.</p>
        )}
        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <button className="btn ghost" disabled={busy} onClick={onDone}>
            Cancel
          </button>
          <button className="btn" disabled={busy} onClick={() => finish(false)}>
            Close, keep worktree
          </button>
          <button className={`btn ${dirty ? 'danger' : 'primary'}`} disabled={busy || dirty === null} onClick={() => finish(true)}>
            {dirty ? 'Close and delete changes' : 'Close and remove worktree'}
          </button>
        </div>
      </div>
    </div>
  )
}

function FindBar({ sessionId }: { sessionId: string }): JSX.Element {
  const [q, setQ] = useState('')
  const [found, setFound] = useState<boolean | null>(null)
  const { set } = useStore.getState()
  const opts = { decorations: { matchOverviewRuler: '#f2cc60', activeMatchColorOverviewRuler: '#7ee0c3', matchBackground: '#6b5a1a', activeMatchBackground: '#1f6f5c' } }
  const go = (dir: 'next' | 'prev'): void => {
    const s = getTerminal(sessionId)?.search
    if (!s || !q) return
    setFound(dir === 'next' ? s.findNext(q, opts) : s.findPrevious(q, opts))
  }
  const close = (): void => {
    getTerminal(sessionId)?.search?.clearDecorations()
    set({ findOpen: false })
    getTerminal(sessionId)?.term.focus()
  }
  return (
    <div className="find-bar">
      <input
        autoFocus
        placeholder="Find in terminal"
        value={q}
        onChange={(e) => {
          setQ(e.target.value)
          setFound(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') go(e.shiftKey ? 'prev' : 'next')
          if (e.key === 'Escape') close()
        }}
      />
      {found === false && <span className="muted small">No match</span>}
      <button className="btn small ghost" onClick={() => go('prev')}>
        Previous
      </button>
      <button className="btn small ghost" onClick={() => go('next')}>
        Next
      </button>
      <button className="icon-btn" title="Close" onClick={close}>
        <Icon name="close" />
      </button>
    </div>
  )
}
