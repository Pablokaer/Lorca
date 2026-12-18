import { useCallback, useEffect, useState } from 'react'
import type { AutopilotItem, WorkItem } from '@shared/types'
import { errMsg, useStore } from '../store'
import { Icon } from './Icon'

/** Azure DevOps work items (or GitHub issues) that can be handed to an agent in one click. */
export function WorkPanel({ projectId }: { projectId: string }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const { set, showToast, addSession } = useStore.getState()
  const [data, setData] = useState<{ source: 'azure' | 'github'; items: WorkItem[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [starting, setStarting] = useState<string | null>(null)
  const [filter, setFilter] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await window.pod.forge.workItems(projectId))
      setError(null)
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setLoading(false)
    }
  }, [projectId])
  useEffect(() => {
    setData(null)
    void load()
  }, [load])

  const start = async (item: WorkItem): Promise<void> => {
    setStarting(item.id)
    try {
      const s = await window.pod.forge.startWorkItem(projectId, item)
      addSession(s)
      showToast(`Started ${s.title} on ${s.worktree?.branch}`)
    } catch (e) {
      showToast(errMsg(e))
    } finally {
      setStarting(null)
    }
  }

  const items = (data?.items ?? []).filter((i) =>
    `${i.id} ${i.title} ${i.tags.join(' ')} ${i.assignedTo ?? ''}`.toLowerCase().includes(filter.toLowerCase())
  )
  const agentLabel = settings?.agents[settings.defaultAgent]?.label ?? 'agent'

  return (
    <div className="panel-col">
      <AutopilotBox projectId={projectId} />
      <div className="branch-line">
        <span className="muted small">
          {data ? (data.source === 'azure' ? 'Azure DevOps work items' : 'GitHub issues') : 'Work items'}
        </span>
        <span className="spacer" />
        <button className="icon-btn" title="Refresh" onClick={() => void load()} disabled={loading}>
          <Icon name="refresh" />
        </button>
      </div>
      {error ? (
        <div className="pad small">
          <div className="error">{error}</div>
          {/Settings|token/i.test(error) && (
            <button className="btn small" style={{ marginTop: 8 }} onClick={() => set({ settingsOpen: true })}>
              Open Settings
            </button>
          )}
        </div>
      ) : (
        <>
          <input className="files-filter" placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <div className="muted small files-hint">Start: new branch + {agentLabel}, which receives the item to work on.</div>
          <ul className="work-list">
            {loading && !data && <li className="muted small pad">Loading…</li>}
            {data && items.length === 0 && <li className="muted small pad">Nothing to show.</li>}
            {items.map((i) => (
              <li key={i.id} className="work-item">
                <div className="work-top">
                  <span className="work-id">{i.source === 'azure' ? `#${i.id}` : `#${i.id}`}</span>
                  <span className="work-title" title={i.title}>
                    {i.title}
                  </span>
                </div>
                <div className="work-meta">
                  <span className="pill">{i.type}</span>
                  <span className="pill">{i.state}</span>
                  {i.tags.slice(0, 3).map((t) => (
                    <span key={t} className={`pill ${t === 'ai-ready' ? 'pill-accent' : ''}`}>
                      {t}
                    </span>
                  ))}
                  <span className="spacer" />
                  <button className="btn small ghost" onClick={() => window.pod.openExternal(i.url)}>
                    Open
                  </button>
                  <button className="btn small primary" disabled={starting === i.id} onClick={() => start(i)}>
                    {starting === i.id ? 'Starting…' : 'Start'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function AutopilotBox({ projectId }: { projectId: string }): JSX.Element {
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const { set, showToast } = useStore.getState()
  const [items, setItems] = useState<AutopilotItem[]>([])
  const [busy, setBusy] = useState(false)
  const cfg = project?.autopilot

  useEffect(() => {
    window.pod.autopilot.items(projectId).then(setItems).catch(() => setItems([]))
    return window.pod.autopilot.onUpdate((pid, list) => pid === projectId && setItems(list))
  }, [projectId])

  const toggle = async (): Promise<void> => {
    const next = { enabled: !cfg?.enabled, concurrency: cfg?.concurrency ?? 1, agent: cfg?.agent ?? 'claude', intervalMin: cfg?.intervalMin ?? 10 }
    await window.pod.projects.update(projectId, { autopilot: next })
    await useStore.getState().loadProjects()
    if (next.enabled) void checkNow()
  }
  const checkNow = async (): Promise<void> => {
    setBusy(true)
    try {
      setItems(await window.pod.autopilot.tick(projectId))
    } catch (e) {
      showToast(errMsg(e))
    } finally {
      setBusy(false)
    }
  }
  const label: Record<AutopilotItem['state'], string> = { running: 'working', pr: 'PR open', stopped: 'stopped', failed: 'failed' }

  return (
    <div className={`autopilot ${cfg?.enabled ? 'on' : ''}`}>
      <div className="row">
        <b>Autopilot</b>
        <span className={`pill ${cfg?.enabled ? 'pill-accent' : ''}`}>{cfg?.enabled ? `on · ${cfg.concurrency} at a time` : 'off'}</span>
        <span className="spacer" />
        <button className="btn small ghost" onClick={() => set({ projectSettingsOpen: projectId })}>
          Configure
        </button>
        <button className="btn small" onClick={toggle}>
          {cfg?.enabled ? 'Turn off' : 'Turn on'}
        </button>
      </div>
      {cfg?.enabled && (
        <div className="muted small">
          Starts agents on ai-ready items, watches for their pull requests and sends new review comments back. Checks every{' '}
          {cfg.intervalMin} min.{' '}
          <button className="link-btn" disabled={busy} onClick={checkNow}>
            {busy ? 'Checking…' : 'Check now'}
          </button>
        </div>
      )}
      {items.length > 0 && (
        <ul className="ap-list">
          {[...items].reverse().slice(0, 12).map((i) => (
            <li key={`${i.source}-${i.itemId}`}>
              <span className={`ap-state ${i.state}`}>{label[i.state]}</span>
              <span className="ap-title" title={i.error ?? i.title}>
                #{i.itemId} {i.title}
              </span>
              {i.prUrl && (
                <button className="link-btn" onClick={() => window.pod.openExternal(i.prUrl!)}>
                  PR
                </button>
              )}
              {i.state !== 'running' && (
                <button className="icon-btn" title="Forget (Autopilot may pick it up again)" onClick={() => window.pod.autopilot.forget(projectId, i.itemId).then(() => window.pod.autopilot.items(projectId).then(setItems))}>
                  <Icon name="close" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
