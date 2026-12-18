import { useEffect, useMemo, useRef, useState } from 'react'
import type { SessionInfo, Shortcut } from '@shared/types'
import { useStore } from '../store'
import { getTerminal } from '../terminals'
import { Icon } from './Icon'

export function ShortcutOverlay({ session, projectId }: { session: SessionInfo; projectId: string }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const { set, showToast } = useStore.getState()
  const [shortcuts, setShortcuts] = useState<Shortcut[]>([])
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [pendingArgs, setPendingArgs] = useState<Shortcut | null>(null)
  const [args, setArgs] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    window.pod.shortcuts.list(projectId).then(setShortcuts)
  }, [projectId])

  const agent = settings?.agents[session.agent]
  // Skill shortcuts make no sense in a plain shell; shell commands make no sense inside an agent.
  const usable = useMemo(
    () =>
      shortcuts.filter((s) =>
        session.kind === 'agent' && agent?.command ? s.kind !== 'shell' : s.kind === 'shell'
      ),
    [shortcuts, agent]
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return usable
    return usable.filter((s) =>
      `${s.label} ${s.description ?? ''} ${s.category} ${s.value}`.toLowerCase().includes(q)
    )
  }, [usable, query])

  const groups = useMemo(() => {
    const map = new Map<string, Shortcut[]>()
    for (const s of filtered) map.set(s.category, [...(map.get(s.category) ?? []), s])
    return [...map.entries()]
  }, [filtered])
  const flat = groups.flatMap(([, list]) => list)

  useEffect(() => setIndex(0), [query])
  useEffect(() => {
    listRef.current?.querySelector('.sc.selected')?.scrollIntoView({ block: 'nearest' })
  }, [index])

  const close = (): void => {
    set({ overlayOpen: false })
    getTerminal(session.id)?.term.focus()
  }

  const run = async (s: Shortcut, a: string): Promise<void> => {
    try {
      const line = await window.pod.pty.runShortcut(session.id, s.id, a)
      showToast(`Sent: ${line.length > 90 ? line.slice(0, 90) + '…' : line}`)
      close()
    } catch (e) {
      showToast(String((e as Error).message))
    }
  }

  const choose = (s: Shortcut | undefined): void => {
    if (!s) return
    if (s.argsPrompt) {
      setPendingArgs(s)
      setArgs('')
    } else run(s, '')
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (pendingArgs) setPendingArgs(null)
      else close()
    } else if (!pendingArgs && e.key === 'ArrowDown') {
      e.preventDefault()
      setIndex((i) => Math.min(i + 1, flat.length - 1))
    } else if (!pendingArgs && e.key === 'ArrowUp') {
      e.preventDefault()
      setIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (pendingArgs) run(pendingArgs, args)
      else choose(flat[index])
    }
  }

  let n = -1
  return (
    <div className="overlay-backdrop" onMouseDown={close}>
      <div className="overlay" onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <div className="overlay-head">
          <span className="overlay-target">
            Shortcuts <span className="muted">for</span> {session.title}
            {agent && agent.label !== session.title && <span className="muted"> · {agent.label}</span>}
          </span>
          <button className="icon-btn" onClick={close}>
            <Icon name="close" />
          </button>
        </div>

        {pendingArgs ? (
          <div className="args-step">
            <div className="args-title">{pendingArgs.label}</div>
            {pendingArgs.description && <div className="muted small">{pendingArgs.description}</div>}
            <label>
              {pendingArgs.argsPrompt}
              <input autoFocus value={args} onChange={(e) => setArgs(e.target.value)} placeholder="Enter to run" />
            </label>
            <div className="modal-actions">
              <button className="btn ghost" onClick={() => setPendingArgs(null)}>
                Back
              </button>
              <button className="btn primary" onClick={() => run(pendingArgs, args)}>
                Run
              </button>
            </div>
          </div>
        ) : (
          <>
            <input
              className="overlay-search"
              autoFocus
              placeholder="Search skills and routines…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="overlay-list" ref={listRef}>
              {groups.length === 0 && <div className="muted pad">Nothing matches.</div>}
              {groups.map(([cat, list]) => (
                <div key={cat} className="sc-group">
                  <div className="sc-cat">{cat}</div>
                  <div className="sc-grid">
                    {list.map((s) => {
                      n++
                      const mine = n
                      return (
                        <button
                          key={s.id}
                          className={`sc ${mine === index ? 'selected' : ''}`}
                          onMouseEnter={() => setIndex(mine)}
                          onClick={() => choose(s)}
                          title={s.description}
                        >
                          <span className="sc-label">
                            {s.label}
                            {s.kind === 'chain' && <span className="pill">{s.steps?.length} steps</span>}
                          </span>
                          {s.description && <span className="sc-desc">{s.description}</span>}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
        <div className="overlay-foot">
          <span className="muted small">↑↓ to move · Enter to run · Esc to close</span>
          <span className="spacer" />
          <button className="btn ghost small" onClick={() => set({ skillsOpen: true, overlayOpen: false })}>
            Manage skills
          </button>
          <button className="btn ghost small" onClick={() => window.pod.shortcuts.editUserFile()}>
            Edit shortcuts
          </button>
        </div>
      </div>
    </div>
  )
}
