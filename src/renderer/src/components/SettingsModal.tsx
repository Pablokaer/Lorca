import { useEffect, useState } from 'react'
import type { AgentDefinition, AgentProfile, AppSettings, DoctorResult, PriceRate, Schedule, Shortcut, UpdateStatus } from '@shared/types'
import { errMsg, useStore } from '../store'
import { Icon } from './Icon'

type Row = AgentDefinition & { key: string }
type Section = 'general' | 'agents' | 'profiles' | 'quality' | 'costs' | 'azure' | 'notify' | 'schedules' | 'phone' | 'security' | 'diagnostics' | 'updates'

const SECTIONS: [Section, string][] = [
  ['general', 'General'],
  ['agents', 'Agents'],
  ['profiles', 'Profiles'],
  ['quality', 'Review & limits'],
  ['costs', 'Costs'],
  ['azure', 'Azure DevOps'],
  ['notify', 'Notifications'],
  ['schedules', 'Schedules'],
  ['phone', 'Phone'],
  ['security', 'Security'],
  ['diagnostics', 'Diagnostics'],
  ['updates', 'Updates']
]

export function SettingsModal(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const { set, showToast } = useStore.getState()
  const [section, setSection] = useState<Section>('general')
  const [draft, setDraft] = useState<AppSettings | null>(settings)
  const [rows, setRows] = useState<Row[]>(settings ? Object.entries(settings.agents).map(([key, a]) => ({ key, ...a })) : [])
  const [prices, setPrices] = useState<[string, PriceRate][]>(settings ? Object.entries(settings.prices) : [])
  const [error, setError] = useState<string | null>(null)
  if (!draft) return null

  const update = (i: number, patch: Partial<Row>): void => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  const save = async (): Promise<void> => {
    setError(null)
    const keys = rows.map((r) => r.key.trim())
    if (keys.some((k) => !/^[a-z0-9-]+$/.test(k))) return setError('Agent ids may only use a-z, 0-9 and -.')
    if (new Set(keys).size !== keys.length) return setError('Agent ids must be unique.')
    if (rows.some((r) => !r.label.trim())) return setError('Every agent needs a name.')
    if (prices.some(([k, p]) => !k.trim() || !(p.input >= 0) || !(p.output >= 0))) return setError('Every price needs a model name and numbers.')
    const agents = Object.fromEntries(
      rows.map((r) => [
        r.key.trim(),
        {
          label: r.label.trim(),
          command: r.command.trim(),
          skillInvocation: r.skillInvocation,
          ...(r.hooks ? { hooks: r.hooks } : {})
        }
      ])
    )
    const defaultAgent = agents[draft.defaultAgent] ? draft.defaultAgent : keys[0]
    try {
      const saved = await window.pod.settings.update({
        ...draft,
        agents,
        defaultAgent,
        prices: Object.fromEntries(prices.map(([k, p]) => [k.trim().toLowerCase(), { input: Number(p.input), output: Number(p.output) }]))
      })
      set({ settings: saved, settingsOpen: false })
      void window.pod.applyBackground()
      showToast('Settings saved')
    } catch (e) {
      setError(errMsg(e))
    }
  }

  const pickDir = async (): Promise<void> => {
    const dir = await window.pod.pickFolder(draft.cloneDir)
    if (dir) setDraft({ ...draft, cloneDir: dir })
  }

  return (
    <div className="modal-backdrop" onMouseDown={() => set({ settingsOpen: false })}>
      <div className="modal wide settings" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Settings</h2>
        <div className="settings-body">
          <nav className="settings-nav">
            {SECTIONS.map(([k, label]) => (
              <button key={k} className={`rtab ${section === k ? 'active' : ''}`} onClick={() => setSection(k)}>
                {label}
              </button>
            ))}
          </nav>
          <div className="settings-pane">
            {section === 'general' && (
              <>
                <label>
                  Clone new repositories into
                  <div className="row">
                    <input value={draft.cloneDir} onChange={(e) => setDraft({ ...draft, cloneDir: e.target.value })} />
                    <button className="btn" onClick={pickDir}>
                      Browse…
                    </button>
                  </div>
                </label>
                <Check
                  checked={draft.notifyWhenDone}
                  onChange={(v) => setDraft({ ...draft, notifyWhenDone: v })}
                  label="Notify me when an agent finishes or needs input while Lorca is in the background"
                />
                <Check
                  checked={draft.worktreeByDefault}
                  onChange={(v) => setDraft({ ...draft, worktreeByDefault: v })}
                  label="Start new agents on their own branch (git worktree) by default"
                />
                <Check
                  checked={draft.persistentSessions}
                  onChange={(v) => setDraft({ ...draft, persistentSessions: v })}
                  label="Keep agents running when Lorca closes and reconnect on the next start"
                />
                <Check
                  checked={draft.editorIntelliSense}
                  onChange={(v) => setDraft({ ...draft, editorIntelliSense: v })}
                  label="Editor IntelliSense for TypeScript/JavaScript (loads a heavier worker; off keeps the app light)"
                />
                <div className="two-col">
                  <label>
                    Where agents run
                    <select value={draft.terminalBackend} onChange={(e) => setDraft({ ...draft, terminalBackend: e.target.value as AppSettings['terminalBackend'] })}>
                      <option value="auto">Automatic (tmux on macOS/Linux, Lorca&apos;s host on Windows)</option>
                      <option value="tmux">tmux</option>
                      <option value="host">Lorca&apos;s terminal host</option>
                      <option value="none">In Lorca (stop when Lorca closes)</option>
                    </select>
                  </label>
                  <label>
                    Language
                    <select value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value as AppSettings['language'] })}>
                      <option value="auto">Same as the system</option>
                      <option value="en">English</option>
                      <option value="pt-BR">Português (Brasil)</option>
                    </select>
                  </label>
                  <label>
                    Theme
                    <select value={draft.theme} onChange={(e) => setDraft({ ...draft, theme: e.target.value as AppSettings['theme'] })}>
                      <option value="dark">Dark</option>
                      <option value="high-contrast">High contrast</option>
                    </select>
                  </label>
                </div>
                <p className="muted small">Changing where agents run applies after restarting Lorca.</p>
                <Check checked={draft.startAtLogin} onChange={(v) => setDraft({ ...draft, startAtLogin: v })} label="Start Lorca when I log in (installed builds)" />
                <Check
                  checked={draft.keepInBackground}
                  onChange={(v) => setDraft({ ...draft, keepInBackground: v })}
                  label="Keep Lorca running in the tray when its window closes, so schedules and Autopilot keep working"
                />
              </>
            )}

            {section === 'agents' && (
              <>
                <p className="muted small">
                  The command is typed into a shell in the project folder. <b>/skill</b> invocation is for agents with slash
                  commands (Claude Code); other agents are told to follow the skill&apos;s SKILL.md. <b>Hooks</b> lets Claude Code
                  report exactly when it is working, waiting for you, or done.
                </p>
                <table className="agents-table">
                  <thead>
                    <tr>
                      <th>Default</th>
                      <th>Id</th>
                      <th>Name</th>
                      <th>Command</th>
                      <th>Skills via</th>
                      <th>Hooks</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={i}>
                        <td>
                          <input type="radio" name="default-agent" checked={draft.defaultAgent === r.key} onChange={() => setDraft({ ...draft, defaultAgent: r.key })} />
                        </td>
                        <td>
                          <input value={r.key} onChange={(e) => update(i, { key: e.target.value })} />
                        </td>
                        <td>
                          <input value={r.label} onChange={(e) => update(i, { label: e.target.value })} />
                        </td>
                        <td>
                          <input value={r.command} placeholder="(plain shell)" onChange={(e) => update(i, { command: e.target.value })} />
                        </td>
                        <td>
                          <select value={r.skillInvocation} onChange={(e) => update(i, { skillInvocation: e.target.value as Row['skillInvocation'] })}>
                            <option value="slash">/skill</option>
                            <option value="prompt">prompt</option>
                          </select>
                        </td>
                        <td>
                          <select value={r.hooks ?? ''} onChange={(e) => update(i, { hooks: e.target.value ? 'claude' : undefined })}>
                            <option value="">none</option>
                            <option value="claude">Claude Code</option>
                          </select>
                        </td>
                        <td>
                          <button className="icon-btn" title="Remove" disabled={rows.length === 1} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
                            <Icon name="close" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div>
                  <button
                    className="btn small"
                    onClick={() => setRows((x) => [...x, { key: `agent-${x.length + 1}`, label: 'New agent', command: '', skillInvocation: 'prompt' }])}
                  >
                    Add agent
                  </button>
                </div>
              </>
            )}

            {section === 'costs' && (
              <>
                <p className="muted small">
                  Lorca reads token counts from Claude Code&apos;s session logs and estimates cost with these prices (USD per million
                  tokens). The name is matched against the model id. Cache writes count 1.25× and cache reads 0.1× the input price.
                  Check current prices and edit them here; these are estimates, not your bill.
                </p>
                <table className="agents-table">
                  <thead>
                    <tr>
                      <th>Model name contains</th>
                      <th>Input $/M</th>
                      <th>Output $/M</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {prices.map(([k, p], i) => (
                      <tr key={i}>
                        <td>
                          <input value={k} onChange={(e) => setPrices((ps) => ps.map((x, j) => (j === i ? [e.target.value, x[1]] : x)))} />
                        </td>
                        <td>
                          <input type="number" min={0} step="0.01" value={p.input} onChange={(e) => setPrices((ps) => ps.map((x, j) => (j === i ? [x[0], { ...x[1], input: Number(e.target.value) }] : x)))} />
                        </td>
                        <td>
                          <input type="number" min={0} step="0.01" value={p.output} onChange={(e) => setPrices((ps) => ps.map((x, j) => (j === i ? [x[0], { ...x[1], output: Number(e.target.value) }] : x)))} />
                        </td>
                        <td>
                          <button className="icon-btn" onClick={() => setPrices((ps) => ps.filter((_, j) => j !== i))}>
                            <Icon name="close" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div>
                  <button className="btn small" onClick={() => setPrices((ps) => [...ps, ['', { input: 0, output: 0 }]])}>
                    Add model
                  </button>
                </div>
              </>
            )}

            {section === 'profiles' && <ProfilesSection draft={draft} setDraft={setDraft} />}
            {section === 'azure' && <AzureSection draft={draft} setDraft={setDraft} />}
            {section === 'phone' && <PhoneSection draft={draft} setDraft={setDraft} />}
            {section === 'updates' && <UpdatesSection draft={draft} setDraft={setDraft} />}
            {section === 'quality' && <QualitySection draft={draft} setDraft={setDraft} />}
            {section === 'notify' && <NotifySection draft={draft} setDraft={setDraft} />}
            {section === 'schedules' && <SchedulesSection draft={draft} setDraft={setDraft} />}
            {section === 'diagnostics' && <DiagnosticsSection />}
            {section === 'security' && <SecuritySection draft={draft} setDraft={setDraft} />}
          </div>
        </div>
        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <button className="btn ghost" onClick={() => set({ settingsOpen: false })}>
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

function Check(props: { checked: boolean; onChange(v: boolean): void; label: string }): JSX.Element {
  return (
    <label className="check">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span>{props.label}</span>
    </label>
  )
}

interface SectionProps {
  draft: AppSettings
  setDraft(d: AppSettings): void
}

function ProfilesSection({ draft, setDraft }: SectionProps): JSX.Element {
  const profiles = draft.profiles ?? []
  const agentKeys = Object.keys(draft.agents)
  const change = (i: number, patch: Partial<AgentProfile>): void =>
    setDraft({ ...draft, profiles: profiles.map((p, j) => (j === i ? { ...p, ...patch } : p)) })
  const add = (): void =>
    setDraft({ ...draft, profiles: [...profiles, { id: `p${Date.now().toString(36)}`, name: 'New profile', agent: draft.defaultAgent, permissionMode: 'default' }] })
  const remove = (i: number): void => setDraft({ ...draft, profiles: profiles.filter((_, j) => j !== i) })

  return (
    <>
      <h3>Agent profiles</h3>
      <p className="muted small">
        Presets for starting an agent with a chosen model, permission posture and worktree. They appear in the command bar (Ctrl+P) as
        &quot;New agent: &lt;name&gt;&quot;. Model and permissions apply to Claude Code.
      </p>
      {profiles.map((p, i) => (
        <div key={p.id} className="profile-row">
          <input aria-label="Profile name" placeholder="Name" value={p.name} onChange={(e) => change(i, { name: e.target.value })} />
          <select aria-label="Agent" value={p.agent} onChange={(e) => change(i, { agent: e.target.value })}>
            {agentKeys.map((k) => (
              <option key={k} value={k}>
                {draft.agents[k].label}
              </option>
            ))}
          </select>
          <input aria-label="Model" placeholder="model (optional)" value={p.model ?? ''} onChange={(e) => change(i, { model: e.target.value || undefined })} />
          <select aria-label="Permission mode" value={p.permissionMode ?? 'default'} onChange={(e) => change(i, { permissionMode: e.target.value as AgentProfile['permissionMode'] })}>
            <option value="default">Ask for permission</option>
            <option value="plan">Plan only</option>
            <option value="yolo">Skip prompts</option>
          </select>
          <label className="chk">
            <input type="checkbox" checked={!!p.worktree} onChange={(e) => change(i, { worktree: e.target.checked })} /> Worktree
          </label>
          <button className="icon-btn" aria-label="Remove profile" onClick={() => remove(i)}>
            <Icon name="close" />
          </button>
        </div>
      ))}
      <button className="btn small" onClick={add}>
        Add profile
      </button>
    </>
  )
}

function AzureSection({ draft, setDraft }: SectionProps): JSX.Element {
  const { set } = useStore.getState()
  const [token, setToken] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const az = draft.azure
  const saveToken = async (value: string | null): Promise<void> => {
    try {
      const s = await window.pod.settings.setAzurePat(value)
      set({ settings: s })
      setDraft({ ...draft, azure: { ...draft.azure, hasToken: s.azure.hasToken } })
      setToken('')
      setMsg(value ? 'Token saved.' : 'Token removed.')
    } catch (e) {
      setMsg(errMsg(e))
    }
  }
  const test = async (): Promise<void> => {
    setMsg('Testing…')
    try {
      // Save the address first so the test uses what is on screen.
      set({ settings: await window.pod.settings.update({ azure: draft.azure }) })
      setMsg(await window.pod.settings.testAzure())
    } catch (e) {
      setMsg(errMsg(e))
    }
  }
  return (
    <>
      <p className="muted small">
        Used for the Work panel, pull requests and review comments when a project&apos;s remote is on Azure DevOps (the
        organisation and project are then taken from the remote). Create a personal access token with <b>Work Items: Read</b> and{' '}
        <b>Code: Read &amp; Write</b>. It is stored encrypted with your system keychain.
      </p>
      <label>
        Organisation URL
        <input placeholder="https://dev.azure.com/my-org" value={az.orgUrl} onChange={(e) => setDraft({ ...draft, azure: { ...az, orgUrl: e.target.value } })} />
      </label>
      <label>
        Project
        <input value={az.project} onChange={(e) => setDraft({ ...draft, azure: { ...az, project: e.target.value } })} />
      </label>
      <label>
        Work items filter (WIQL condition)
        <textarea className="textarea mono" rows={3} value={az.query} onChange={(e) => setDraft({ ...draft, azure: { ...az, query: e.target.value } })} />
      </label>
      <label>
        Personal access token {az.hasToken && <span className="pill">saved</span>}
        <div className="row">
          <input type="password" placeholder={az.hasToken ? 'Enter a new token to replace it' : 'Paste the token'} value={token} onChange={(e) => setToken(e.target.value)} />
          <button className="btn" disabled={!token.trim()} onClick={() => saveToken(token)}>
            Save token
          </button>
          {az.hasToken && (
            <button className="btn ghost" onClick={() => saveToken(null)}>
              Remove
            </button>
          )}
        </div>
      </label>
      <div className="row">
        <button className="btn small" disabled={!az.orgUrl || !az.project || !az.hasToken} onClick={test}>
          Test connection
        </button>
        {msg && <span className="small muted">{msg}</span>}
      </div>
    </>
  )
}

function PhoneSection({ draft, setDraft }: SectionProps): JSX.Element {
  const { set } = useStore.getState()
  const [info, setInfo] = useState<{ running: boolean; urls: string[]; labels?: string[]; qr: string | null; error?: string } | null>(null)
  const refresh = async (): Promise<void> => setInfo(await window.pod.phone.info())
  useEffect(() => {
    void refresh()
  }, [])
  const toggle = async (enabled: boolean): Promise<void> => {
    const next = { ...draft, phone: { ...draft.phone, enabled } }
    setDraft(next)
    set({ settings: await window.pod.settings.update({ phone: next.phone }) })
    await refresh()
  }
  const savePhone = async (patch: Partial<AppSettings['phone']>): Promise<void> => {
    const phone = { ...draft.phone, ...patch }
    setDraft({ ...draft, phone })
    set({ settings: await window.pod.settings.update({ phone }) })
    await refresh()
  }
  return (
    <>
      <p className="muted small">
        Follow your agents from your phone: see who is working, finished or waiting, read their latest output, reply, and run
        shortcuts. Lorca serves a small page on your local network only; the phone must be on the same Wi-Fi. The page is
        protected by a secret token inside the QR code. With HTTPS on, traffic is encrypted; a new phone must be approved on this
        computer before it can do anything; and repeated bad codes are locked out.
      </p>
      <label className="check">
        <input type="checkbox" checked={draft.phone.enabled} onChange={(e) => void toggle(e.target.checked)} />
        <span>Allow phone access on port</span>
        <input
          className="port-input"
          type="number"
          min={1024}
          max={65535}
          value={draft.phone.port}
          onChange={(e) => setDraft({ ...draft, phone: { ...draft.phone, port: Number(e.target.value) } })}
        />
      </label>
      {draft.phone.enabled && (
        <div className="phone-opts">
          <label className="check small">
            <input type="checkbox" checked={draft.phone.https} onChange={(e) => void savePhone({ https: e.target.checked })} />
            <span>Encrypt with HTTPS (a self-signed certificate; your phone shows a one-time &quot;not private&quot; warning to accept)</span>
          </label>
          <label className="check small">
            <input type="checkbox" checked={draft.phone.requireApproval} onChange={(e) => void savePhone({ requireApproval: e.target.checked })} />
            <span>Approve each new phone on this computer before it can connect</span>
          </label>
          <label className="check small">
            <input type="checkbox" checked={draft.phone.readOnly} onChange={(e) => void savePhone({ readOnly: e.target.checked })} />
            <span>Read-only: phones can watch, but not type or run anything</span>
          </label>
        </div>
      )}
      {draft.phone.enabled && <PhoneDevices />}
      {draft.phone.enabled && info && (
        <div className="phone-box">
          {info.error && <div className="error">{info.error}</div>}
          {info.qr ? <img src={info.qr} alt="QR code to open Lorca on your phone" width={180} height={180} /> : <div className="muted">No network address found.</div>}
          <div>
            <p className="small">Scan with your phone&apos;s camera, then add the page to your home screen.</p>
            {info.urls.map((u, i) => (
              <div key={u} className="mono small url-line">
                {info.labels?.[i] && <span className="pill">{info.labels[i]}</span>} {u.replace(/#t=.*/, '#t=…')}
              </div>
            ))}
            <p className="muted small">
              {info.urls[0]?.startsWith('https') ? 'Served over HTTPS.' : 'Served over HTTP (turn on HTTPS above to encrypt).'} Away
              from home: install Tailscale on this computer and your phone; Lorca lists a Tailscale address that works anywhere.
            </p>
            <button
              className="btn small"
              style={{ marginTop: 8 }}
              onClick={async () => setInfo(await window.pod.phone.rotate())}
              title="Phones paired with the old code lose access"
            >
              New pairing code
            </button>
          </div>
        </div>
      )}
    </>
  )
}

function UpdatesSection({ draft, setDraft }: SectionProps): JSX.Element {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [version, setVersion] = useState('')
  useEffect(() => {
    window.pod.updates.status().then(setStatus)
    window.pod.appInfo().then((i) => setVersion(i.version))
    return window.pod.updates.onStatus(setStatus)
  }, [])
  const text: Record<UpdateStatus['state'], string> = {
    idle: '',
    checking: 'Checking…',
    available: 'Update available.',
    downloading: `Downloading ${status?.version ?? ''}…`,
    ready: `Version ${status?.version} is ready.`,
    none: 'You have the latest version.',
    error: `Update failed: ${status?.error}`,
    disabled: status?.error ?? 'Updates are not available in this build.'
  }
  return (
    <>
      <p className="small">Lorca {version}</p>
      <Check checked={draft.autoUpdate} onChange={(v) => setDraft({ ...draft, autoUpdate: v })} label="Check for updates automatically" />
      <div className="row">
        <button className="btn small" onClick={async () => setStatus(await window.pod.updates.check())}>
          Check now
        </button>
        {status?.state === 'ready' && (
          <button className="btn small primary" onClick={() => window.pod.updates.install()}>
            Restart and update
          </button>
        )}
        {status && <span className="small muted">{text[status.state]}</span>}
      </div>
    </>
  )
}

function QualitySection({ draft, setDraft }: SectionProps): JSX.Element {
  const ar = draft.autoReview
  const b = draft.budget
  const reviewers = Object.entries(draft.agents).filter(([, a]) => a.hooks === 'claude')
  return (
    <>
      <h3>Code review of every run</h3>
      <p className="muted small">
        Lorca snapshots the code before and after each agent run, so you can review exactly what that run changed (Code review
        button, Ctrl+Shift+D). Ctrl+Shift+E opens the last run with a reviewer agent explaining it.
      </p>
      <Check
        checked={draft.runReview.record}
        onChange={(v) => setDraft({ ...draft, runReview: { ...draft.runReview, record: v } })}
        label="Record every agent run for code review"
      />
      <Check
        checked={draft.gateMerge}
        onChange={(v) => setDraft({ ...draft, gateMerge: v })}
        label="Merge gate: block merging a worktree when the project's tests fail"
      />
      <Check
        checked={draft.runReview.autoExplain}
        onChange={(v) => setDraft({ ...draft, runReview: { ...draft.runReview, autoExplain: v } })}
        label="Have a reviewer agent explain every run automatically (uses extra tokens)"
      />
      <h3>Second-agent review</h3>
      <p className="muted small">
        When an agent finishes with changes, another agent reviews them (bugs first) and its review is sent back to the first
        one. You can also start a review any time with the Review button. The reviewer must be an agent with hooks.
      </p>
      <Check checked={ar.enabled} onChange={(v) => setDraft({ ...draft, autoReview: { ...ar, enabled: v } })} label="Review automatically when an agent finishes" />
      <div className="two-col">
        <label>
          Reviewer
          <select value={ar.agent} onChange={(e) => setDraft({ ...draft, autoReview: { ...ar, agent: e.target.value } })}>
            {reviewers.map(([k, a]) => (
              <option key={k} value={k}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Reviews per agent (at most)
          <input type="number" min={1} max={5} value={ar.maxRounds} onChange={(e) => setDraft({ ...draft, autoReview: { ...ar, maxRounds: Number(e.target.value) } })} />
        </label>
      </div>
      <h3>Spending limit per agent</h3>
      <p className="muted small">Per-project limits are in each project&apos;s settings. Lorca warns at 80%.</p>
      <div className="two-col">
        <label>
          Limit per agent (USD, 0 = none)
          <input type="number" min={0} step="0.5" value={b.perSessionUsd} onChange={(e) => setDraft({ ...draft, budget: { ...b, perSessionUsd: Number(e.target.value) } })} />
        </label>
        <label>
          When the limit is reached
          <select value={b.action} onChange={(e) => setDraft({ ...draft, budget: { ...b, action: e.target.value as 'warn' | 'interrupt' } })}>
            <option value="warn">Notify me</option>
            <option value="interrupt">Notify me and interrupt the agent</option>
          </select>
        </label>
      </div>
    </>
  )
}

function NotifySection({ draft, setDraft }: SectionProps): JSX.Element {
  const p = draft.push
  const [msg, setMsg] = useState<string | null>(null)
  const { set } = useStore.getState()
  const suggest = (): string => `pod-${Math.random().toString(36).slice(2, 8)}${Math.random().toString(36).slice(2, 8)}`
  return (
    <>
      <Check
        checked={draft.notifyWhenDone}
        onChange={(v) => setDraft({ ...draft, notifyWhenDone: v })}
        label="System notifications when an agent finishes or needs input while Lorca is in the background"
      />
      <h3>Push to your phone (ntfy)</h3>
      <p className="muted small">
        Install the free ntfy app, subscribe to the topic below, and Lorca sends a push when an agent needs you, finishes, or a pull
        request is ready. Anyone who knows the topic name can read it, so keep it long and random, or use your own server.
      </p>
      <Check checked={p.enabled} onChange={(v) => setDraft({ ...draft, push: { ...p, enabled: v, topic: p.topic || suggest() } })} label="Send push notifications" />
      <div className="two-col">
        <label>
          Server
          <input value={p.server} onChange={(e) => setDraft({ ...draft, push: { ...p, server: e.target.value } })} />
        </label>
        <label>
          Topic
          <div className="row">
            <input value={p.topic} onChange={(e) => setDraft({ ...draft, push: { ...p, topic: e.target.value } })} />
            <button className="btn small" onClick={() => setDraft({ ...draft, push: { ...p, topic: suggest() } })}>
              New
            </button>
          </div>
        </label>
      </div>
      <div className="row">
        <button
          className="btn small"
          disabled={!p.topic}
          onClick={async () => {
            setMsg('Sending…')
            try {
              set({ settings: await window.pod.settings.update({ push: p }) })
              await window.pod.push.test()
              setMsg('Sent. Check your phone.')
            } catch (e) {
              setMsg(errMsg(e))
            }
          }}
        >
          Send a test
        </button>
        {msg && <span className="small muted">{msg}</span>}
      </div>
      <h3>Team webhooks</h3>
      <p className="muted small">Also post agent notifications to a Slack or Discord channel. Create an incoming webhook in that app and paste its URL.</p>
      <label>
        Slack webhook URL
        <input
          placeholder="https://hooks.slack.com/services/…"
          value={draft.slackWebhook ?? ''}
          onChange={(e) => setDraft({ ...draft, slackWebhook: e.target.value })}
        />
      </label>
      <label>
        Discord webhook URL
        <input
          placeholder="https://discord.com/api/webhooks/…"
          value={draft.discordWebhook ?? ''}
          onChange={(e) => setDraft({ ...draft, discordWebhook: e.target.value })}
        />
      </label>
    </>
  )
}

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function SchedulesSection({ draft, setDraft }: SectionProps): JSX.Element {
  const projects = useStore((s) => s.projects)
  const { showToast } = useStore.getState()
  const [shortcuts, setShortcuts] = useState<Shortcut[]>([])
  const list = draft.schedules
  const setList = (l: Schedule[]): void => setDraft({ ...draft, schedules: l })
  useEffect(() => {
    window.pod.shortcuts.list(projects[0]?.id).then((l) => setShortcuts(l.filter((x) => x.kind !== 'shell')))
  }, [projects])
  const upd = (i: number, patch: Partial<Schedule>): void => setList(list.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  return (
    <>
      <p className="muted small">
        Run a skill or routine at set times, for example a nightly security check. Schedules run while Lorca is open (turn on
        &quot;keep running in the tray&quot; in General so closing the window does not stop them).
      </p>
      {list.length === 0 && <p className="muted small">No schedules yet.</p>}
      {list.map((s, i) => (
        <div key={s.id} className="schedule-card">
          <div className="row">
            <input type="checkbox" checked={s.enabled} onChange={(e) => upd(i, { enabled: e.target.checked })} title="Enabled" />
            <input value={s.label} onChange={(e) => upd(i, { label: e.target.value })} />
            <input type="time" value={s.time} onChange={(e) => upd(i, { time: e.target.value })} className="time-input" />
            <button className="btn small ghost" onClick={() => window.pod.schedules.run(s.id).then(() => showToast(`Started "${s.label}"`)).catch((e) => showToast(errMsg(e)))}>
              Run now
            </button>
            <button className="icon-btn" title="Delete" onClick={() => setList(list.filter((_, j) => j !== i))}>
              <Icon name="close" />
            </button>
          </div>
          <div className="row">
            {DAY_LABELS.map((d, n) => (
              <label key={d} className="check small day">
                <input type="checkbox" checked={s.days.includes(n)} onChange={(e) => upd(i, { days: e.target.checked ? [...s.days, n].sort() : s.days.filter((x) => x !== n) })} />
                {d}
              </label>
            ))}
          </div>
          <div className="three-col">
            <select value={s.projectId} onChange={(e) => upd(i, { projectId: e.target.value })}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select value={s.shortcutId} onChange={(e) => upd(i, { shortcutId: e.target.value })}>
              {shortcuts.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </select>
            <select value={s.agent} onChange={(e) => upd(i, { agent: e.target.value })}>
              {Object.entries(draft.agents)
                .filter(([, a]) => a.command)
                .map(([k, a]) => (
                  <option key={k} value={k}>
                    {a.label}
                  </option>
                ))}
            </select>
          </div>
          <label className="check small">
            <input type="checkbox" checked={s.worktree} onChange={(e) => upd(i, { worktree: e.target.checked })} />
            <span>On a fresh branch in its own worktree</span>
          </label>
        </div>
      ))}
      <div>
        <button
          className="btn small"
          disabled={!projects.length}
          onClick={() =>
            setList([
              ...list,
              {
                id: `sch-${Date.now().toString(36)}`,
                projectId: projects[0]?.id ?? '',
                label: 'Nightly security check',
                time: '02:00',
                days: [1, 2, 3, 4, 5],
                shortcutId: 'security-check',
                agent: draft.defaultAgent,
                worktree: false,
                enabled: true
              }
            ])
          }
        >
          Add schedule
        </button>
      </div>
    </>
  )
}

function DiagnosticsSection(): JSX.Element {
  const [results, setResults] = useState<DoctorResult[] | null>(null)
  const [busy, setBusy] = useState(false)
  const { showToast } = useStore.getState()
  const run = async (): Promise<void> => {
    setBusy(true)
    try {
      setResults(await window.pod.diagnostics.doctor())
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void run()
  }, [])
  return (
    <>
      <p className="muted small">Checks the tools Lorca relies on. If something misbehaves, copy the diagnostics and send them along.</p>
      <ul className="doctor-list">
        {!results && <li className="muted small">Checking…</li>}
        {results?.map((r) => (
          <li key={r.name}>
            <span className={`doctor-state ${r.ok ? 'ok' : r.optional ? 'off' : 'bad'}`}>{r.ok ? 'OK' : r.optional ? 'Off' : 'Problem'}</span>
            <b>{r.name}</b>
            <span className="muted small">{r.detail}</span>
          </li>
        ))}
      </ul>
      <div className="row">
        <button className="btn small" disabled={busy} onClick={run}>
          Check again
        </button>
        <button className="btn small" onClick={() => window.pod.diagnostics.copy().then(() => showToast('Diagnostics copied to the clipboard'))}>
          Copy diagnostics
        </button>
        <button className="btn small ghost" onClick={() => window.pod.diagnostics.openLogs()}>
          Show log file
        </button>
      </div>
    </>
  )
}

function PhoneDevices(): JSX.Element {
  const [data, setData] = useState<{ devices: import('@shared/types').PhoneDevice[]; pending: import('@shared/types').PhoneDevice[] }>({ devices: [], pending: [] })
  const refresh = (): void => void window.pod.phone.devices().then(setData)
  useEffect(() => {
    refresh()
    return window.pod.phone.onPending(() => refresh())
  }, [])
  const all = [...data.pending.filter((p) => !data.devices.some((d) => d.id === p.id)), ...data.devices]
  if (!all.length) return <p className="muted small">No phones have connected yet.</p>
  return (
    <div className="device-list">
      <div className="small">Phones</div>
      {all.map((d) => {
        const pending = !data.devices.some((x) => x.id === d.id) || (!d.approved && data.devices.some((x) => x.id === d.id && !x.approved))
        const approved = data.devices.some((x) => x.id === d.id && x.approved)
        return (
          <div key={d.id} className="device-row">
            <span className="device-name">
              {d.name} <span className="muted small">{d.ip}</span>
            </span>
            <span className={`pill ${approved ? 'pill-accent' : 'pill-danger'}`}>{approved ? 'approved' : pending ? 'waiting' : 'blocked'}</span>
            <span className="spacer" />
            {!approved && (
              <button className="btn small" onClick={() => window.pod.phone.approve(d.id).then(refresh)}>
                Approve
              </button>
            )}
            {approved && (
              <button className="btn small" onClick={() => window.pod.phone.deny(d.id).then(refresh)}>
                Block
              </button>
            )}
            <button className="icon-btn" title="Forget" onClick={() => window.pod.phone.forget(d.id).then(refresh)}>
              <Icon name="close" />
            </button>
          </div>
        )
      })}
    </div>
  )
}

function SecuritySection({ draft, setDraft }: SectionProps): JSX.Element {
  const { set, showToast } = useStore.getState()
  const [status, setStatus] = useState<{ encryptionAvailable: boolean; hasObfuscatedSecret: boolean; secretCount: number; updatesSigned: boolean; packaged: boolean } | null>(null)
  useEffect(() => {
    window.pod.ui.securityStatus().then(setStatus)
  }, [])
  return (
    <>
      <h3>Stored tokens</h3>
      <p className="muted small">
        Lorca stores the Azure token, the phone pairing code and its HTTPS certificate. {status?.encryptionAvailable
          ? 'They are encrypted with this computer\'s keychain.'
          : 'This computer has no keychain, so they are only lightly obfuscated — turn on the option below to refuse storing them unencrypted.'}
      </p>
      {status && (
        <p className="small">
          {status.secretCount} stored secret{status.secretCount === 1 ? '' : 's'}
          {status.hasObfuscatedSecret && <span className="warn"> · some are not encrypted</span>}
        </p>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={draft.requireSecretEncryption}
          onChange={(e) => setDraft({ ...draft, requireSecretEncryption: e.target.checked })}
        />
        <span>Refuse to store tokens if this computer has no secure keychain</span>
      </label>
      <div className="row">
        <button
          className="btn small danger"
          onClick={() => {
            if (confirm('Remove all stored tokens (Azure, phone pairing, HTTPS certificate)? You will re-enter them when needed.'))
              window.pod.ui.clearTokens().then(async () => set({ settings: await window.pod.settings.get() }))
          }}
        >
          Forget all stored tokens
        </button>
        <span className="muted small">Turns off phone access until you re-pair.</span>
      </div>

      <h3>Privacy lock</h3>
      <label>
        Blur the window after idle (minutes, 0 = never)
        <input
          type="number"
          min={0}
          max={240}
          value={draft.lockAfterMin}
          onChange={(e) => setDraft({ ...draft, lockAfterMin: Number(e.target.value) })}
        />
      </label>
      <p className="muted small">Hides what is on screen when you step away. It is not a password — agents keep running behind it.</p>

      <h3>Updates</h3>
      <p className="small">
        {status?.packaged
          ? status.updatesSigned
            ? 'This build can verify and install signed updates from GitHub Releases.'
            : 'This build is unsigned: it will not auto-update, and an unsigned installer is only as trustworthy as where you downloaded it. Add signing certificates (see the README) for verified updates.'
          : 'Running from source; update checking applies to installed builds.'}
      </p>

      <h3>Project trust</h3>
      <p className="muted small">
        A newly opened repository starts untrusted: Lorca does not load its own shortcuts, commands or skills, and will not run
        Autopilot or scheduled routines for it, until you trust it from the banner at the top of that project. This stops a
        cloned repo from slipping in actions that run on your machine.
      </p>
      <button className="btn small" onClick={() => showToast('Open a project and use the banner at the top to trust it.')}>
        How project trust works
      </button>
    </>
  )
}
