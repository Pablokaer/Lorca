import { useEffect, useState } from 'react'
import type { SkillInfo } from '@shared/types'
import { useStore } from '../store'

export function SkillsManager(): JSX.Element {
  const projectId = useStore((s) => s.selectedProjectId)
  const { set, showToast } = useStore.getState()
  const [bundled, setBundled] = useState<SkillInfo[]>([])
  const [all, setAll] = useState<SkillInfo[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [overwrite, setOverwrite] = useState(false)

  const refresh = async (): Promise<void> => {
    const b = await window.pod.skills.bundled()
    setBundled(b)
    setPicked(new Set(b.filter((s) => !s.installed).map((s) => s.name)))
    setAll(await window.pod.skills.list(projectId ?? undefined))
  }
  useEffect(() => {
    refresh()
  }, [])

  const toggle = (name: string): void =>
    setPicked((p) => {
      const n = new Set(p)
      if (n.has(name)) n.delete(name)
      else n.add(name)
      return n
    })

  const install = async (): Promise<void> => {
    const res = await window.pod.skills.install([...picked], overwrite)
    showToast(
      `Installed ${res.installed.length} skill(s) into ${res.target}` +
        (res.skipped.length ? `, skipped ${res.skipped.length} already there` : '')
    )
    refresh()
  }

  const installedHere = all.filter((s) => s.source !== 'bundled')

  return (
    <div className="modal-backdrop" onMouseDown={() => set({ skillsOpen: false })}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Skills</h2>
        <p className="muted small">
          Bundled skills are copied into <code>~/.claude/skills</code>, where Claude Code picks them up as{' '}
          <code>/skill-name</code> commands. Every skill found there, in the project&apos;s{' '}
          <code>.claude/skills</code>, or in <code>.claude/commands</code> also appears in the shortcuts overlay.
        </p>

        <div className="skills-cols">
          <div>
            <h3>Bundled with Lorca</h3>
            <ul className="skill-list">
              {bundled.map((s) => (
                <li key={s.name}>
                  <label className="check">
                    <input type="checkbox" checked={picked.has(s.name)} onChange={() => toggle(s.name)} />
                    <span>
                      <span>
                        <b>/{s.name}</b> {s.installed && <span className="pill">installed</span>}
                      </span>
                      <span className="sc-desc">{s.description}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <label className="check small">
              <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
              Overwrite skills that are already installed
            </label>
          </div>
          <div>
            <h3>Available to agents now</h3>
            <ul className="skill-list">
              {installedHere.length === 0 && <li className="muted">None yet.</li>}
              {installedHere.map((s) => (
                <li key={`${s.source}:${s.name}`}>
                  <b>/{s.name}</b> <span className="pill">{s.source}</span>
                  <span className="sc-desc">{s.description}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="modal-actions">
          <button className="btn" onClick={() => set({ skillsOpen: false, skillBuilderOpen: true })}>
            New skill…
          </button>
          <span className="spacer" />
          <button className="btn ghost" onClick={() => set({ skillsOpen: false })}>
            Close
          </button>
          <button className="btn primary" disabled={picked.size === 0} onClick={install}>
            Install {picked.size} selected
          </button>
        </div>
      </div>
    </div>
  )
}
