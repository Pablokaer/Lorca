import { useStore } from '../store'

/** A banner listing agents asking for approval, with Approve / Deny and a jump-to-agent. */
export function ApprovalBar(): JSX.Element | null {
  const approvals = useStore((s) => s.approvals)
  const setActive = useStore((s) => s.setActiveSession)
  const sessions = useStore((s) => s.sessions)
  const selectProject = useStore((s) => s.selectProject)
  if (!approvals.length) return null

  function go(sessionId: string): void {
    const s = sessions.find((x) => x.id === sessionId)
    if (!s) return
    selectProject(s.projectId)
    setActive(s.projectId, sessionId)
  }

  return (
    <div className="approval-bar" role="alertdialog" aria-label="Approvals needed">
      {approvals.map((a) => (
        <div key={a.id} className="approval-row">
          <span className="approval-text">
            <b>{a.title}</b> {a.message}
          </span>
          <span className="spacer" />
          <button className="btn small ghost" onClick={() => go(a.sessionId)}>
            Go to agent
          </button>
          <button className="btn small" onClick={() => window.pod.approvals.resolve(a.id, false)}>
            Deny
          </button>
          <button className="btn small primary" onClick={() => window.pod.approvals.resolve(a.id, true)}>
            Approve
          </button>
        </div>
      ))}
    </div>
  )
}
