import { useState } from 'react'
import { errMsg, useStore } from '../store'

const TEMPLATE = `# What this skill does

Goal: one sentence on the outcome.

## Steps
1. …
2. …
3. …

## Rules
- …

## Report
End with: …
`

/** Writes a new SKILL.md and, optionally, a shortcut button for it. */
export function SkillBuilder(): JSX.Element {
  const projectId = useStore((s) => s.selectedProjectId)
  const projects = useStore((s) => s.projects)
  const { set, showToast } = useStore.getState()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [body, setBody] = useState(TEMPLATE)
  const [scope, setScope] = useState<'user' | 'project'>('user')
  const [withShortcut, setWithShortcut] = useState(true)
  const [label, setLabel] = useState('')
  const [category, setCategory] = useState('Mine')
  const [argsPrompt, setArgsPrompt] = useState('')
  const [error, setError] = useState<string | null>(null)
  const project = projects.find((p) => p.id === projectId)

  const slug = (v: string): string =>
    v
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+/, '')
      .slice(0, 64)

  const create = async (): Promise<void> => {
    setError(null)
    try {
      const file = await window.pod.skills.create({
        name,
        description,
        body,
        scope,
        projectId: scope === 'project' ? (projectId ?? undefined) : undefined,
        shortcut: withShortcut ? { label: label || `/${name}`, category, argsPrompt } : undefined
      })
      showToast(`Created ${file}`)
      set({ skillBuilderOpen: false })
    } catch (e) {
      setError(errMsg(e))
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={() => set({ skillBuilderOpen: false })}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()}>
        <h2>New skill</h2>
        <div className="two-col">
          <label>
            Name (becomes /name)
            <input autoFocus value={name} placeholder="deploy-staging" onChange={(e) => setName(slug(e.target.value))} />
          </label>
          <label>
            Save to
            <select value={scope} onChange={(e) => setScope(e.target.value as 'user' | 'project')}>
              <option value="user">All projects (~/.claude/skills)</option>
              <option value="project" disabled={!project}>
                This project only{project ? ` (${project.name})` : ''}
              </option>
            </select>
          </label>
        </div>
        <label>
          Description: when should the agent use it?
          <input
            value={description}
            placeholder="Deploy the current branch to staging and smoke-test it. Use with /deploy-staging."
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label>
          Instructions
          <textarea className="textarea mono" rows={12} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={withShortcut} onChange={(e) => setWithShortcut(e.target.checked)} />
          <span>Add a button for it to the shortcuts overlay</span>
        </label>
        {withShortcut && (
          <div className="three-col">
            <label>
              Button label
              <input value={label} placeholder={name ? `/${name}` : 'Deploy to staging'} onChange={(e) => setLabel(e.target.value)} />
            </label>
            <label>
              Category
              <input value={category} onChange={(e) => setCategory(e.target.value)} />
            </label>
            <label>
              Ask for input (optional)
              <input value={argsPrompt} placeholder="e.g. Ticket id" onChange={(e) => setArgsPrompt(e.target.value)} />
            </label>
          </div>
        )}
        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <button className="btn ghost" onClick={() => set({ skillBuilderOpen: false })}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name || !description.trim() || !body.trim()} onClick={create}>
            Create skill
          </button>
        </div>
      </div>
    </div>
  )
}
