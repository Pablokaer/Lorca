import { useCallback, useEffect, useRef, useState } from 'react'
import type { FileEntry } from '@shared/types'
import { useStore } from '../store'
import { typeIntoActive } from '../terminals'
import { Icon } from './Icon'

function relative(root: string, p: string): string {
  const r = p.startsWith(root) ? p.slice(root.length).replace(/^[\\/]/, '') : p
  return r.replace(/\\/g, '/')
}

export function FileTree({ projectId, root }: { projectId: string; root: string }): JSX.Element {
  const [version, setVersion] = useState(0)
  const [filter, setFilter] = useState('')

  useEffect(() => {
    window.pod.fs.watch(projectId, root).catch(() => undefined)
    return window.pod.fs.onChanged((changed) => {
      if (changed === root) setVersion((v) => v + 1)
    })
  }, [projectId, root])

  return (
    <div className="files">
      <div className="files-head">
        <span className="muted small files-root" title={root}>
          {root.split(/[\\/]/).pop()}
        </span>
        <span className="spacer" />
        <button className="icon-btn" title="Refresh" onClick={() => setVersion((v) => v + 1)}>
          <Icon name="refresh" />
        </button>
      </div>
      <input
        className="files-filter"
        placeholder="Filter open folders…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <div className="files-hint muted small">Click: mention in the agent · double-click: edit</div>
      <div className="tree">
        <Dir
          key={root}
          projectId={projectId}
          root={root}
          path={root}
          depth={0}
          version={version}
          filter={filter.toLowerCase()}
        />
      </div>
    </div>
  )
}

function Dir(props: {
  projectId: string
  root: string
  path: string
  depth: number
  version: number
  filter: string
}): JSX.Element {
  const { projectId, root, path, depth, version, filter } = props
  const [entries, setEntries] = useState<FileEntry[] | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const clickTimer = useRef<ReturnType<typeof setTimeout>>()
  const { showToast } = useStore.getState()

  const load = useCallback(() => {
    window.pod.fs
      .list(projectId, path)
      .then(setEntries)
      .catch(() => setEntries([]))
  }, [projectId, path])
  useEffect(load, [load, version])

  if (!entries) return <div className="muted small pad">Loading…</div>

  const shown = filter ? entries.filter((e) => e.isDir || e.name.toLowerCase().includes(filter)) : entries

  const mention = (e: FileEntry): void => {
    const rel = relative(root, e.path)
    if (!typeIntoActive(`@${rel} `)) showToast('Start an agent first to mention files in it.')
  }

  return (
    <ul className="tree-list">
      {shown.map((e) => (
        <li key={e.path}>
          <div
            className="tree-row"
            style={{ paddingLeft: 8 + depth * 12 }}
            onClick={(ev) => {
              if (e.isDir) return setOpen((o) => ({ ...o, [e.path]: !o[e.path] }))
              // Wait to see whether this is the first half of a double-click (open in editor).
              clearTimeout(clickTimer.current)
              if (ev.detail === 1) clickTimer.current = setTimeout(() => mention(e), 250)
            }}
            onDoubleClick={() => {
              clearTimeout(clickTimer.current)
              if (!e.isDir) useStore.getState().set({ center: { kind: 'editor', path: e.path }, overlayOpen: false })
            }}
            onContextMenu={(ev) => {
              ev.preventDefault()
              window.pod.fs.reveal(projectId, e.path)
            }}
            title={relative(root, e.path)}
          >
            <span className="tree-icon">{e.isDir && <Icon name={open[e.path] ? 'chevron-down' : 'chevron-right'} />}</span>
            <span className={e.isDir ? 'tree-dir' : 'tree-file'}>{e.name}</span>
          </div>
          {e.isDir && open[e.path] && (
            <Dir projectId={projectId} root={root} path={e.path} depth={depth + 1} version={version} filter={filter} />
          )}
        </li>
      ))}
    </ul>
  )
}
