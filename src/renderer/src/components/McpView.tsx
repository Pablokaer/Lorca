import { useEffect, useState } from 'react'
import type { McpServer } from '@shared/types'
import { errMsg, useStore } from '../store'
import { Icon } from './Icon'

/** Manage the MCP servers a project's agents can use (stored in the project's .mcp.json). */
export function McpView({ projectId }: { projectId: string }): JSX.Element {
  const set = useStore((s) => s.set)
  const showToast = useStore((s) => s.showToast)
  const [servers, setServers] = useState<McpServer[]>([])
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    window.pod.mcp.get(projectId).then((s) => {
      setServers(s)
      setLoaded(true)
    })
  }, [projectId])

  const change = (i: number, patch: Partial<McpServer>): void => setServers((list) => list.map((s, j) => (j === i ? { ...s, ...patch } : s)))
  const add = (): void => setServers((list) => [...list, { name: '', command: '', args: [] }])
  const remove = (i: number): void => setServers((list) => list.filter((_, j) => j !== i))

  async function saveAll(): Promise<void> {
    try {
      await window.pod.mcp.save(projectId, servers.filter((s) => s.name && s.command))
      showToast('Saved .mcp.json')
    } catch (e) {
      showToast(errMsg(e))
    }
  }

  return (
    <div className="center-view mcp-view">
      <div className="center-head">
        <h2>MCP servers</h2>
        <button className="btn small ghost" onClick={() => set({ center: null })}>
          Back to terminal
        </button>
      </div>
      <p className="muted small">
        Tools your agents can call, written to this project&apos;s <code>.mcp.json</code> (the format Claude Code and other MCP clients
        read). Changes apply the next time an agent starts.
      </p>
      {loaded && !servers.length && <p className="muted">No MCP servers configured.</p>}
      {servers.map((s, i) => (
        <div key={i} className="mcp-row">
          <input placeholder="name" aria-label="Server name" value={s.name} onChange={(e) => change(i, { name: e.target.value })} />
          <input placeholder="command (e.g. npx)" aria-label="Command" value={s.command} onChange={(e) => change(i, { command: e.target.value })} />
          <input
            placeholder="args (space-separated)"
            aria-label="Arguments"
            value={(s.args ?? []).join(' ')}
            onChange={(e) => change(i, { args: e.target.value.split(/\s+/).filter(Boolean) })}
          />
          <button className="icon-btn" aria-label="Remove server" onClick={() => remove(i)}>
            <Icon name="close" />
          </button>
        </div>
      ))}
      <div className="row">
        <button className="btn small" onClick={add}>
          Add server
        </button>
        <button className="btn small primary" onClick={saveAll}>
          Save
        </button>
      </div>
    </div>
  )
}
