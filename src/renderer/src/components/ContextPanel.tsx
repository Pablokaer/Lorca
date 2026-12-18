import { useEffect, useState } from 'react'
import type { ContextPin } from '@shared/types'
import { errMsg, useStore } from '../store'
import { Icon } from './Icon'

/** Project memory (CLAUDE.md) editor plus pinned context snippets injected into agents. */
export function ContextPanel({ projectId }: { projectId: string }): JSX.Element {
  const set = useStore((s) => s.set)
  const showToast = useStore((s) => s.showToast)
  const [memory, setMemory] = useState('')
  const [savedMemory, setSavedMemory] = useState('')
  const [pins, setPins] = useState<ContextPin[]>([])
  const [label, setLabel] = useState('')
  const [text, setText] = useState('')

  useEffect(() => {
    window.pod.memory.get(projectId).then((t) => {
      setMemory(t)
      setSavedMemory(t)
    })
    window.pod.pins.list(projectId).then(setPins)
  }, [projectId])

  async function saveMemory(): Promise<void> {
    try {
      await window.pod.memory.save(projectId, memory)
      setSavedMemory(memory)
      showToast('Saved CLAUDE.md')
    } catch (e) {
      showToast(errMsg(e))
    }
  }

  async function addPin(): Promise<void> {
    if (!text.trim()) return
    const pin = await window.pod.pins.add(projectId, label.trim() || 'Note', text.trim())
    setPins((p) => [...p, pin])
    setLabel('')
    setText('')
  }

  async function removePin(id: string): Promise<void> {
    await window.pod.pins.remove(projectId, id)
    setPins((p) => p.filter((x) => x.id !== id))
  }

  return (
    <div className="center-view context-panel">
      <div className="center-head">
        <h2>Project context</h2>
        <button className="btn small ghost" onClick={() => set({ center: null })}>
          Back to terminal
        </button>
      </div>
      <div className="context-body">
        <section>
          <h3>Memory (CLAUDE.md)</h3>
          <p className="muted small">Standing instructions every Claude Code agent in this project reads automatically.</p>
          <textarea
            className="memory-editor"
            value={memory}
            aria-label="Project memory"
            placeholder="# Project notes the agents should always know…"
            onChange={(e) => setMemory(e.target.value)}
          />
          <button className="btn small" disabled={memory === savedMemory} onClick={saveMemory}>
            Save
          </button>
        </section>
        <section>
          <h3>Pinned context</h3>
          <p className="muted small">Snippets you can send into any running agent with one click.</p>
          <div className="pin-add">
            <input placeholder="Label" value={label} aria-label="Pin label" onChange={(e) => setLabel(e.target.value)} />
            <textarea placeholder="Text to pin…" value={text} aria-label="Pin text" onChange={(e) => setText(e.target.value)} />
            <button className="btn small" disabled={!text.trim()} onClick={addPin}>
              Add pin
            </button>
          </div>
          <ul className="pin-list">
            {pins.map((p) => (
              <li key={p.id}>
                <div className="pin-label">{p.label}</div>
                <div className="pin-text">{p.text}</div>
                <button className="icon-btn" aria-label={`Remove ${p.label}`} onClick={() => removePin(p.id)}>
                  <Icon name="close" />
                </button>
              </li>
            ))}
            {!pins.length && <li className="muted">No pins yet.</li>}
          </ul>
        </section>
      </div>
    </div>
  )
}
