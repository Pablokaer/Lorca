import { useEffect, useState } from 'react'
import type { AutopilotConfig, PermissionRules, Project } from '@shared/types'
import { errMsg, useStore } from '../store'
import { Icon } from './Icon'

export function ProjectSettings({ projectId }: { projectId: string }): JSX.Element | null {
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const settings = useStore((s) => s.settings)
  const { set, showToast, loadProjects } = useStore.getState()
  const [draft, setDraft] = useState<Partial<Project>>({})
  const [detected, setDetected] = useState<{ run: string | null; check: string | null }>({ run: null, check: null })
  const [perms, setPerms] = useState<PermissionRules | null>(null)
  const [presets, setPresets] = useState<{ label: string; rules: string[] }[]>([])
  const [newRule, setNewRule] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!project) return
    setDraft({
      runCommand: project.runCommand ?? '',
      checkCommand: project.checkCommand ?? '',
      checksOnFinish: project.checksOnFinish ?? false,
      budgetUsd: project.budgetUsd ?? 0,
      containerImage: project.containerImage ?? '',
      autopilot: project.autopilot ?? { enabled: false, concurrency: 1, agent: settings?.defaultAgent ?? 'claude', intervalMin: 10 }
    })
    Promise.all([window.pod.projects.detectRun(projectId), window.pod.checks.detect(projectId)]).then(([run, check]) => setDetected({ run, check }))
    window.pod.permissions.get(projectId).then(setPerms).catch((e) => setError(errMsg(e)))
    window.pod.permissions.presets().then(setPresets)
  }, [projectId])

  if (!project) return null
  const ap = draft.autopilot as AutopilotConfig | undefined
  const close = (): void => set({ projectSettingsOpen: null })

  const save = async (): Promise<void> => {
    setError(null)
    try {
      await window.pod.projects.update(projectId, draft)
      if (perms) await window.pod.permissions.set(projectId, perms)
      await loadProjects()
      showToast('Project settings saved')
      close()
    } catch (e) {
      setError(errMsg(e))
    }
  }

  const addRule = (list: 'allow' | 'deny', rules: string[]): void =>
    setPerms((p) => (p ? { ...p, [list]: [...new Set([...p[list], ...rules])] } : p))
  const removeRule = (list: 'allow' | 'deny', rule: string): void =>
    setPerms((p) => (p ? { ...p, [list]: p[list].filter((r) => r !== rule) } : p))

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Project settings · {project.name}</h2>

        <h3>Running and checking</h3>
        <div className="two-col">
          <label>
            Run command (Run button)
            <input value={draft.runCommand ?? ''} placeholder={detected.run ?? 'npm run dev'} onChange={(e) => setDraft({ ...draft, runCommand: e.target.value })} />
          </label>
          <label>
            Check command (tests, lint)
            <input value={draft.checkCommand ?? ''} placeholder={detected.check ?? 'npm test'} onChange={(e) => setDraft({ ...draft, checkCommand: e.target.value })} />
          </label>
        </div>
        <p className="muted small">Leave empty to use what Lorca detects{detected.check ? ` (${detected.check})` : ''}.</p>
        <label className="check">
          <input type="checkbox" checked={!!draft.checksOnFinish} onChange={(e) => setDraft({ ...draft, checksOnFinish: e.target.checked })} />
          <span>Run the checks automatically when an agent finishes with changes, and rank race candidates by the result</span>
        </label>

        <h3>Spending and isolation</h3>
        <div className="two-col">
          <label>
            Spending limit for this project&apos;s open agents (USD, 0 = none)
            <input type="number" min={0} step="0.5" value={draft.budgetUsd ?? 0} onChange={(e) => setDraft({ ...draft, budgetUsd: Number(e.target.value) })} />
          </label>
          <label>
            Run agents in this Docker image (macOS/Linux; empty = on this machine)
            <input value={draft.containerImage ?? ''} placeholder="e.g. my-team/agents:latest" onChange={(e) => setDraft({ ...draft, containerImage: e.target.value })} />
          </label>
        </div>
        {draft.containerImage && (
          <p className="muted small">
            The image must contain the agent CLIs and git. The project and its worktrees are mounted at the same paths and your
            ~/.claude sign-in is shared. On macOS, Claude Code status inside containers is guessed (hooks need host networking).
          </p>
        )}

        <h3>Agent permissions (Claude Code)</h3>
        <p className="muted small">
          Commands and tools Claude Code may use here without asking. Saved in <code>.claude/settings.local.json</code>, which is
          not committed.
        </p>
        {perms && (
          <div className="two-col">
            {(['allow', 'deny'] as const).map((list) => (
              <div key={list}>
                <div className="small">{list === 'allow' ? 'Allowed without asking' : 'Always refused'}</div>
                <ul className="rule-list">
                  {perms[list].length === 0 && <li className="muted small">None</li>}
                  {perms[list].map((r) => (
                    <li key={r}>
                      <code>{r}</code>
                      <button className="icon-btn" onClick={() => removeRule(list, r)}>
                        <Icon name="close" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
        <div className="row">
          <input value={newRule} placeholder="e.g. Bash(npm test:*)" onChange={(e) => setNewRule(e.target.value)} />
          <button className="btn small" disabled={!newRule.trim()} onClick={() => (addRule('allow', [newRule.trim()]), setNewRule(''))}>
            Allow
          </button>
          <button className="btn small" disabled={!newRule.trim()} onClick={() => (addRule('deny', [newRule.trim()]), setNewRule(''))}>
            Refuse
          </button>
        </div>
        <div className="preset-row">
          {presets.map((p) => (
            <button key={p.label} className="btn small ghost" onClick={() => addRule('allow', p.rules)} title={p.rules.join(', ')}>
              + {p.label}
            </button>
          ))}
        </div>

        <h3>Autopilot</h3>
        {ap && (
          <>
            <label className="check">
              <input type="checkbox" checked={ap.enabled} onChange={(e) => setDraft({ ...draft, autopilot: { ...ap, enabled: e.target.checked } })} />
              <span>
                Work through ai-ready work items on my behalf: start agents on their own branches, watch for pull requests, and send
                new review comments back to the agents
              </span>
            </label>
            <div className="three-col">
              <label>
                Agents at the same time
                <input type="number" min={1} max={4} value={ap.concurrency} onChange={(e) => setDraft({ ...draft, autopilot: { ...ap, concurrency: Number(e.target.value) } })} />
              </label>
              <label>
                Agent
                <select value={ap.agent} onChange={(e) => setDraft({ ...draft, autopilot: { ...ap, agent: e.target.value } })}>
                  {Object.entries(settings?.agents ?? {})
                    .filter(([, a]) => a.command)
                    .map(([k, a]) => (
                      <option key={k} value={k}>
                        {a.label}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Check every (minutes)
                <input type="number" min={1} max={240} value={ap.intervalMin} onChange={(e) => setDraft({ ...draft, autopilot: { ...ap, intervalMin: Number(e.target.value) } })} />
              </label>
            </div>
          </>
        )}

        <h3>Safety</h3>
        <div className="row">
          <button
            className="btn small"
            onClick={() =>
              window.pod.safety
                .installHook(projectId)
                .then((f) => showToast(`Installed the secret check as ${f}`))
                .catch((e) => showToast(errMsg(e)))
            }
          >
            Install secret check as a git pre-push hook
          </button>
          <span className="muted small">Also stops agents that push with git directly.</span>
        </div>

        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <button className="btn ghost" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={save}>
            Save
          </button>
        </div>
      </div>
    </div>
  )
}
