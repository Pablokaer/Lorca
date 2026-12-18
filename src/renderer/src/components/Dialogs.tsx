import { useState } from 'react'
import { errMsg, useStore } from '../store'

/** Shown when a push or pull request is blocked because the outgoing changes look like they contain a secret. */
export function SecretsDialog(): JSX.Element | null {
  const secrets = useStore((s) => s.secrets)
  const { set, showToast } = useStore.getState()
  const [busy, setBusy] = useState(false)
  if (!secrets) return null
  const anyway = async (): Promise<void> => {
    setBusy(true)
    try {
      await secrets.retry()
      showToast('Pushed without the secret check.')
    } catch (e) {
      showToast(errMsg(e))
    } finally {
      set({ secrets: null })
    }
  }
  return (
    <div className="modal-backdrop" onMouseDown={() => !busy && (secrets.cancel(), set({ secrets: null }))}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>This push looks like it contains a secret</h2>
        <p className="muted small">
          Lorca checked the commits that would be pushed. Remove the secret (and rotate it if it is real) before pushing. Push anyway
          only if this is a false alarm, such as a test fixture.
        </p>
        <ul className="secret-list">
          {secrets.findings.map((f, i) => (
            <li key={i}>
              <b>{f.rule}</b>
              {f.file && (
                <span className="mono small">
                  {' '}
                  {f.file}
                  {f.line ? `:${f.line}` : ''}
                </span>
              )}
              <div className="mono small muted">{f.preview}</div>
            </li>
          ))}
        </ul>
        <div className="modal-actions">
          <button className="btn danger" disabled={busy} onClick={anyway}>
            Push anyway
          </button>
          <button className="btn primary" disabled={busy} onClick={() => (secrets.cancel(), set({ secrets: null }))}>
            Cancel the push
          </button>
        </div>
      </div>
    </div>
  )
}

export function CheckOutput({ sessionId }: { sessionId: string }): JSX.Element | null {
  const r = useStore((s) => s.checks[sessionId])
  const { set, showToast } = useStore.getState()
  if (!r) return null
  const label = { running: 'Running…', pass: 'Passed', fail: 'Failed', error: 'Could not run' }[r.state]
  return (
    <div className="modal-backdrop" onMouseDown={() => set({ checkView: null })}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()}>
        <h2>
          Checks: <span className={`check-word ${r.state}`}>{label}</span>
        </h2>
        <div className="mono small muted">
          {r.command} · {r.cwd}
          {r.durationMs !== undefined && ` · ${(r.durationMs / 1000).toFixed(1)}s`}
        </div>
        <pre className="check-output">{r.output || (r.state === 'running' ? 'Waiting for output…' : '(no output)')}</pre>
        <div className="modal-actions">
          {r.state === 'fail' && (
            <button
              className="btn"
              onClick={async () => {
                const tail = r.output.split('\n').slice(-60).join('\n').replace(/\s+/g, ' ').slice(-3500)
                await window.pod.pty.sendText(sessionId, `The project checks (${r.command}) failed. Fix the cause, not the tests. Output: ${tail}`)
                set({ checkView: null })
                showToast('Sent the failure to the agent')
              }}
            >
              Send failure to agent
            </button>
          )}
          <button className="btn" disabled={r.state === 'running'} onClick={() => window.pod.checks.run(sessionId).catch((e) => showToast(errMsg(e)))}>
            Run again
          </button>
          <button className="btn primary" onClick={() => set({ checkView: null })}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
