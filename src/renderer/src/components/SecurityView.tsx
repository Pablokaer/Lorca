import { useEffect, useState } from 'react'
import type { SecurityAction, SecuritySettings, SessionInfo } from '@shared/types'
import { errMsg, useStore } from '../store'
import { TerminalView } from './TerminalView'
import { Icon } from './Icon'

/** Pulls the "AUTH-NEEDED:<target>" marker out of a run error. */
function authTarget(e: unknown): string | null {
  const m = /AUTH-NEEDED:(.*)$/.exec(errMsg(e))
  return m ? m[1] : null
}

export function SecurityView({ projectId }: { projectId: string }): JSX.Element {
  const sessions = useStore((s) => s.sessions)
  const status = useStore((s) => s.status)
  const chain = useStore((s) => s.chain)
  const exited = useStore((s) => s.exited)
  const { set, showToast, addSession, removeSession } = useStore.getState()
  const [sec, setSec] = useState<SecuritySettings | null>(null)
  const [reports, setReports] = useState<{ name: string; path: string; mtimeMs: number }[]>([])
  const [target, setTarget] = useState('http://localhost:3000')
  const [authorized, setAuthorized] = useState(false)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  const session = sessions.find((s) => s.projectId === projectId && s.kind === 'security')
  const running = session ? chain[session.id] : undefined
  const alive = session && exited[session.id] === undefined

  const loadReports = (): void => void window.pod.security.reports(projectId).then(setReports).catch(() => setReports([]))
  useEffect(() => {
    window.pod.security.get().then(setSec)
    loadReports()
  }, [projectId])
  // Refresh the report list when a scan finishes.
  useEffect(() => {
    if (session && !running) loadReports()
  }, [running, session?.id])

  if (!sec) return <div className="muted pad">Loading…</div>
  const actions = sec.actions.filter((a) => !a.hidden || editing)
  const projectAuthorized = sec.authorizedTargets[projectId] ?? []

  const run = async (action: SecurityAction): Promise<void> => {
    setBusy(action.id)
    try {
      if (action.kind === 'dynamic') {
        if (!target.trim()) throw new Error('Enter the target of the scan first.')
        if (!authorized && !projectAuthorized.includes(target.trim()))
          throw new Error('Confirm you are authorized to test this target first.')
        if (!projectAuthorized.includes(target.trim())) await window.pod.security.authorize(projectId, target.trim())
      }
      const info = await window.pod.security.run(projectId, action.id, { target: target.trim(), sessionId: session?.id })
      addSession(info, false)
    } catch (e) {
      const t = authTarget(e)
      if (t) showToast(`Confirm you are authorized to test ${t}, then run it again.`)
      else showToast(errMsg(e))
    } finally {
      setBusy(null)
    }
  }

  const needsTarget = actions.some((a) => a.kind === 'dynamic')

  return (
    <div className="compare-view security-view">
      <div className="diff-head">
        <span className="diff-file">Security review</span>
        <span className="muted small">{sessions.find((s) => s.id === session?.id)?.title ? '· session open' : ''}</span>
        {running && (
          <span className="pill pill-accent">
            running: {running.stepLabel} ({running.step}/{running.total})
          </span>
        )}
        <span className="spacer" />
        <button className={`btn small ghost ${editing ? 'on' : ''}`} onClick={() => setEditing((v) => !v)}>
          {editing ? 'Done editing' : 'Edit actions'}
        </button>
        <button className="btn small ghost" onClick={() => set({ center: null })}>
          Back to terminal
        </button>
      </div>

      <div className="sec-body">
        <div className="sec-left">
          <p className="muted small sec-intro">
            Saved security actions run over <b>this project</b>. Pick one and it runs the whole thing in a dedicated security
            session; <b>Full security review</b> runs every static check and writes one report. The static checks read your code,
            dependencies and config. A dynamic scan probes a running target and only runs against one you confirm you are
            authorized to test.
          </p>

          {needsTarget && (
            <div className="sec-target">
              <label className="small">
                Dynamic-scan target
                <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="http://localhost:3000" />
              </label>
              <label className="check small">
                <input
                  type="checkbox"
                  checked={authorized || projectAuthorized.includes(target.trim())}
                  onChange={(e) => setAuthorized(e.target.checked)}
                />
                <span>I own this target or am authorized to test it</span>
              </label>
            </div>
          )}

          <div className="sec-actions">
            {actions.map((a) => (
              <div key={a.id} className={`sec-card ${a.id === 'full' ? 'primary' : ''} ${a.kind === 'dynamic' ? 'dynamic' : ''} ${a.hidden ? 'hidden' : ''}`}>
                <div className="sec-card-top">
                  <b>{a.label}</b>
                  <span className={`pill ${a.kind === 'dynamic' ? 'pill-danger' : ''}`}>{a.kind}</span>
                  {editing && (
                    <ActionMenu action={a} onChange={(next) => window.pod.security.save({ actions: next }).then(setSec)} sec={sec} />
                  )}
                </div>
                <div className="muted small sec-desc">{a.description}</div>
                <div className="sec-steps">{a.steps.map((st) => st.label).join(' → ')}</div>
                <button
                  className={`btn small ${a.id === 'full' ? 'primary' : ''}`}
                  disabled={!!busy || !!running}
                  onClick={() => run(a)}
                >
                  {busy === a.id ? 'Starting…' : running ? 'Busy…' : `Run ${a.label.toLowerCase()}`}
                </button>
              </div>
            ))}
            {editing && <NewActionCard sec={sec} onSaved={setSec} />}
          </div>

          {reports.length > 0 && (
            <div className="sec-reports">
              <div className="section-title">Reports</div>
              <ul>
                {reports.map((r) => (
                  <li key={r.path}>
                    <span className="change-name">{r.name}</span>
                    <span className="muted small">{new Date(r.mtimeMs).toLocaleString()}</span>
                    <button className="btn small ghost" onClick={() => window.pod.fs.open(projectId, r.path)}>
                      Open
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="sec-session">
          <div className="sec-session-head">
            <b>Security session</b>
            {session && <span className={`dot ${status[session.id]?.state ?? 'idle'}`} />}
            <span className="spacer" />
            {session && alive && (
              <>
                {running && (
                  <button className="btn small ghost" onClick={() => window.pod.chains.cancel(session.id)}>
                    Stop
                  </button>
                )}
                <button
                  className="icon-btn"
                  title="Close the security session"
                  onClick={async () => {
                    await window.pod.pty.kill(session.id)
                    removeSession(session.id)
                  }}
                >
                  <Icon name="close" />
                </button>
              </>
            )}
          </div>
          {session && alive ? (
            <div className="sec-term">
              <TerminalView id={session.id} slot="full" focused={false} />
            </div>
          ) : (
            <div className="muted small pad">Run an action and the agent works here. You can also type in it directly.</div>
          )}
        </div>
      </div>
    </div>
  )
}

function ActionMenu({ action, sec, onChange }: { action: SecurityAction; sec: SecuritySettings; onChange(next: SecurityAction[]): void }): JSX.Element {
  const toggleHidden = (): void => onChange(sec.actions.map((a) => (a.id === action.id ? { ...a, hidden: !a.hidden } : a)))
  const remove = (): void => onChange(sec.actions.filter((a) => a.id !== action.id))
  return (
    <span className="sec-card-menu">
      <button className="btn small ghost" onClick={toggleHidden}>
        {action.hidden ? 'Show' : 'Hide'}
      </button>
      {!action.builtin && (
        <button className="btn small ghost" onClick={remove}>
          Delete
        </button>
      )}
    </span>
  )
}

function NewActionCard({ sec, onSaved }: { sec: SecuritySettings; onSaved(s: SecuritySettings): void }): JSX.Element {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [description, setDescription] = useState('')
  const [kind, setKind] = useState<'static' | 'dynamic'>('static')
  const [skills, setSkills] = useState<string[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  const { showToast } = useStore.getState()

  useEffect(() => {
    window.pod.skills.list().then((list) => setSkills(list.map((s) => s.name)))
  }, [])

  const save = async (): Promise<void> => {
    if (!label.trim() || chosen.length === 0) return showToast('Give the action a name and pick at least one step.')
    const id = `custom-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || Date.now().toString(36)}`
    const action: SecurityAction = {
      id,
      label: label.trim(),
      description: description.trim() || 'Custom security action.',
      kind,
      steps: chosen.map((skill) => ({ label: skill, skill }))
    }
    const next = await window.pod.security.save({ actions: [...sec.actions, action] })
    onSaved(next)
    setOpen(false)
    setLabel('')
    setDescription('')
    setChosen([])
  }

  if (!open)
    return (
      <button className="sec-card add" onClick={() => setOpen(true)}>
        + New action
      </button>
    )
  const securitySkills = skills.filter((s) => /scan|audit|security|secret|review|test|explain|iac|sast|dep/.test(s))
  return (
    <div className="sec-card editing">
      <input placeholder="Action name" value={label} onChange={(e) => setLabel(e.target.value)} />
      <input placeholder="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
      <select value={kind} onChange={(e) => setKind(e.target.value as 'static' | 'dynamic')}>
        <option value="static">static (reads the project)</option>
        <option value="dynamic">dynamic (probes a target)</option>
      </select>
      <div className="sec-skill-pick">
        {(securitySkills.length ? securitySkills : skills).map((s) => (
          <label key={s} className="check small">
            <input
              type="checkbox"
              checked={chosen.includes(s)}
              onChange={(e) => setChosen((c) => (e.target.checked ? [...c, s] : c.filter((x) => x !== s)))}
            />
            {s}
          </label>
        ))}
      </div>
      <div className="row">
        <button className="btn small primary" onClick={save}>
          Save action
        </button>
        <button className="btn small ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  )
}
