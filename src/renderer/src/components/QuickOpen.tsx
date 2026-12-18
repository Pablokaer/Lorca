import { useEffect, useMemo, useRef, useState } from 'react'
import { fuzzyFilter } from '@shared/fuzzy'
import { useStore } from '../store'

/** Ctrl+Shift+P fuzzy file finder: type to filter project files, Enter to open in the editor. */
export function QuickOpen(): JSX.Element | null {
  const open = useStore((s) => s.quickOpen)
  const set = useStore((s) => s.set)
  const projectId = useStore((s) => s.selectedProjectId)
  const project = useStore((s) => s.projects.find((p) => p.id === s.selectedProjectId))
  const [files, setFiles] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open || !projectId || !project) return
    setQuery('')
    setActive(0)
    window.pod.files(projectId, project.path).then(setFiles).catch(() => setFiles([]))
    queueMicrotask(() => inputRef.current?.focus())
  }, [open, projectId, project])

  const matches = useMemo(() => fuzzyFilter(query, files, (f) => f, 60), [query, files])

  if (!open || !projectId) return null

  function openFile(path: string): void {
    set({ quickOpen: false, center: { kind: 'editor', path } })
  }

  return (
    <div className="palette-backdrop" onClick={() => set({ quickOpen: false })}>
      <div className="palette" role="dialog" aria-label="Open file" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="Go to file…"
          value={query}
          aria-label="File name"
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') set({ quickOpen: false })
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActive((a) => Math.min(a + 1, matches.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((a) => Math.max(a - 1, 0))
            } else if (e.key === 'Enter' && matches[active]) {
              openFile(matches[active])
            }
          }}
        />
        <ul className="palette-list">
          {matches.map((f, i) => (
            <li key={f} className={i === active ? 'active' : ''} onMouseEnter={() => setActive(i)} onClick={() => openFile(f)}>
              <span className="palette-file-name">{f.split('/').pop()}</span>
              <span className="palette-file-dir">{f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''}</span>
            </li>
          ))}
          {!matches.length && <li className="muted">No files match.</li>}
        </ul>
      </div>
    </div>
  )
}
