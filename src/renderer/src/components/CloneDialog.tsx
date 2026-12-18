import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'

export function CloneDialog(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const { set, loadProjects, selectProject, showToast } = useStore.getState()
  const [url, setUrl] = useState('')
  const [parent, setParent] = useState(settings?.cloneDir ?? '')
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const logRef = useRef<HTMLPreElement>(null)

  useEffect(() => window.pod.projects.onCloneProgress((line) => setLog((l) => [...l.slice(-200), line])), [])
  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight)
  }, [log])

  const close = (): void => {
    if (!busy) set({ cloneOpen: false })
  }

  const pick = async (): Promise<void> => {
    const dir = await window.pod.pickFolder(parent)
    if (dir) setParent(dir)
  }

  const clone = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setLog([])
    try {
      const p = await window.pod.projects.clone(url, parent)
      if (parent !== settings?.cloneDir) {
        set({ settings: await window.pod.settings.update({ cloneDir: parent }) })
      }
      await loadProjects()
      selectProject(p.id)
      showToast(`Cloned ${p.name}`)
      set({ cloneOpen: false })
    } catch (e) {
      setError(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Clone a repository</h2>
        <label>
          Repository URL
          <input
            autoFocus
            placeholder="https://github.com/owner/repo.git or git@github.com:owner/repo.git"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && url && !busy && clone()}
          />
        </label>
        <label>
          Clone into
          <div className="row">
            <input value={parent} onChange={(e) => setParent(e.target.value)} />
            <button className="btn" onClick={pick}>
              Browse…
            </button>
          </div>
        </label>
        {log.length > 0 && (
          <pre className="clone-log" ref={logRef}>
            {log.join('\n')}
          </pre>
        )}
        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <button className="btn ghost" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={clone} disabled={!url.trim() || !parent || busy}>
            {busy ? 'Cloning…' : 'Clone'}
          </button>
        </div>
      </div>
    </div>
  )
}
