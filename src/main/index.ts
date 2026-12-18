import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, shell, Tray } from 'electron'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { readFile, writeFile, stat as fsStat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import QRCode from 'qrcode'
import type {
  AppSettings,
  CandidateSummary,
  Project,
  RaceInfo,
  SessionInfo,
  Shortcut,
  WorkItem,
  WorktreeInfo
} from '@shared/types'
import { ChainRunner } from './chains'
import { FolderWatcher, listDir } from './files'
import * as F from './forge'
import * as G from './git'
import { HookServer } from './hookServer'
import { buildAgentCommand } from './lib/agentCmd'
import { buildHandoffPrompt, formatPins } from './lib/handoff'
import { computeMetrics } from './lib/metrics'
import { buildRunReport } from './lib/report'
import { discordPayload, isDiscordWebhook, isSlackWebhook, slackPayload } from './lib/webhook'
import { parseMcp, serializeMcp } from './lib/mcp'
import { parseBlamePorcelain } from './lib/blame'
import { replaceInFiles, search } from './search'
import { slugify } from './lib/gitParse'
import { claudeHookSettings, withHookSettings } from './lib/hooks'
import { isInside } from './lib/paths'
import { detectRunCommand, findLocalUrl, lastLines } from './lib/run'
import { renderShortcut } from './lib/skills'
import { addUsage } from './lib/usage'
import { lanAddresses, makeSelfSigned, newPhoneToken, PhoneServer } from './phone'
import type { PhoneDevice } from '@shared/types'
import { PtyManager } from './pty'
import { SessionTracker } from './sessions'
import { loadLoginShellPath } from './shellEnv'
import {
  createSkill,
  installBundledSkills,
  listBundledSkills,
  listShortcuts,
  listSkills,
  userShortcutsPath,
  type NewSkill
} from './skills'
import { store } from './store'
import { Updater } from './updater'
import { RunRecorder } from './runs'
import type { SecurityAction } from '@shared/types'
import { buildSecuritySteps, reportPathFor } from './lib/securityRun'
import { Autopilot, Scheduler } from './automation'
import { ChecksRunner } from './checksRunner'
import { runDoctor } from './doctor'
import { History } from './history'
import { HostClient } from './hostClient'
import { budgetLevel } from './lib/budget'
import { detectCheckCommand, rankCandidates } from './lib/checks'
import { containerCommand } from './lib/container'
import { prePushHook, scanDiff } from './lib/secrets'
import { initLog, log, logFile, logTail } from './log'
import { PERMISSION_PRESETS, readPermissions, writePermissions } from './permissions'
import { pushQuietly, sendPush } from './push'
import { extraStore } from './store'
import { tmuxAvailable } from './pty'
import type { Approval, CheckResult, LayoutState, McpServer, PermissionRules, RunEvent, Schedule, Usage } from '@shared/types'

loadLoginShellPath()

let win: BrowserWindow | null = null
const send = (channel: string, ...args: unknown[]): void => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}
const userData = (): string => app.getPath('userData')
const hookSettingsFile = (): string => join(userData(), 'claude-hooks.json')

// ---- terminal output batching: one IPC message per session per tick ----
const pending = new Map<string, string>()
let flushTimer: NodeJS.Timeout | null = null
function queueData(id: string, data: string): void {
  pending.set(id, (pending.get(id) ?? '') + data)
  if (!flushTimer)
    flushTimer = setTimeout(() => {
      flushTimer = null
      for (const [sid, chunk] of pending) send('pty:data', sid, chunk)
      pending.clear()
    }, 8)
}

let ptys: PtyManager
let tracker: SessionTracker
let chains: ChainRunner
let phone: PhoneServer
let updater: Updater
const hookServer = new HookServer(async (id, event, payload) => {
  tracker?.hook(id, event, payload)
  // Record tool calls for the run timeline.
  if (event === 'PostToolUse' && runs) {
    const p = (payload ?? {}) as { tool_name?: string; tool?: string; tool_input?: Record<string, unknown> }
    const tool = String(p.tool_name || p.tool || 'tool')
    runs.addEvent(id, { at: Date.now(), tool, detail: toolDetail(p.tool_input) })
  }
  // Surface permission requests as approvals the user can act on (desktop and phone).
  if (event === 'Notification' && /permission|approve|allow/i.test(String((payload as { message?: string })?.message ?? ''))) {
    addApproval(id, String((payload as { message?: string }).message ?? 'needs your approval'))
  }
  // Hold the agent until the "before" snapshot exists, so the run's diff is complete.
  if (event === 'UserPromptSubmit' && runs) await Promise.race([runs.ready(id), new Promise((r) => setTimeout(r, 12000))])
})

/** A short, safe description of a tool call for the timeline (no large payloads). */
function toolDetail(input?: Record<string, unknown>): string | undefined {
  if (!input) return undefined
  const v = (input.file_path ?? input.path ?? input.command ?? input.pattern ?? input.url) as string | undefined
  return v ? String(v).slice(0, 160) : undefined
}
const watcher = new FolderWatcher((root) => send('fs:changed', root))

function notify(title: string, body: string, sessionId?: string, urgent = false): void {
  const settings = store.settings()
  if (win && win.isFocused()) return
  if (settings.push.enabled && settings.push.topic) pushQuietly(settings.push.server, settings.push.topic, title, body, urgent ? 4 : 3)
  postWebhooks(title, body)
  if (!settings.notifyWhenDone || !Notification.isSupported()) return
  const n = new Notification({ title, body })
  n.on('click', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    if (sessionId) send('session:focus', sessionId)
  })
  n.show()
}

/** Posts an agent notification to configured Slack / Discord webhooks (best effort). */
function postWebhooks(title: string, body: string): void {
  const s = store.settings()
  if (s.slackWebhook && isSlackWebhook(s.slackWebhook)) {
    postJson(s.slackWebhook, slackPayload(title, body)).catch((e) => log.warn('slack webhook', e))
  }
  if (s.discordWebhook && isDiscordWebhook(s.discordWebhook)) {
    postJson(s.discordWebhook, discordPayload(title, body)).catch((e) => log.warn('discord webhook', e))
  }
}

async function postJson(url: string, payload: unknown): Promise<void> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  if (!res.ok) throw new Error(`webhook answered ${res.status}`)
}

let checks: ChecksRunner
let runs: RunRecorder
let history: History
let autopilot: Autopilot
let scheduler: Scheduler
let host: HostClient | null = null
let tray: Tray | null = null
const reviewRounds = new Map<string, number>()
const lastCheckPrint = new Map<string, string>()
const budgetWarned = new Map<string, string>()
const approvals = new Map<string, Approval>()

/** Records an approval request from an agent and surfaces it on the desktop and phone. */
function addApproval(sessionId: string, message: string): void {
  const info = ptys.get(sessionId)
  if (!info) return
  const id = `${sessionId}:${Date.now()}`
  approvals.set(id, { id, sessionId, title: info.title, message: message.slice(0, 300), at: Date.now() })
  send('approvals:changed', [...approvals.values()])
  notify('Approval needed', `${info.title}: ${message.slice(0, 140)}`, sessionId, true)
}

/** Clears an approval; when approving/denying, sends the matching key to the agent. */
function resolveApproval(id: string, approve: boolean): void {
  const a = approvals.get(id)
  if (!a) return
  approvals.delete(id)
  if (ptys.get(a.sessionId)) ptys.write(a.sessionId, approve ? '\r' : '\x1b')
  send('approvals:changed', [...approvals.values()])
}

function initCore(): void {
  ptys = new PtyManager(
    {
      onData: (id, data) => {
        queueData(id, data)
        history.append(id, data)
        const info = ptys.get(id)
        if (info?.kind === 'run' && !info.previewUrl) {
          const url = findLocalUrl(ptys.tail(id))
          if (url) send('session:update', ptys.update(id, { previewUrl: url }))
        }
      },
      onExit: (id, code, detached) => {
        if (!detached) history.update(id, { endedAt: Date.now(), usage: tracker.usageOf(id) })
        if (!detached) void runs.finish(id)
        tracker.exited(id)
        if (!detached) checks.forget(id)
        if (!detached) store.forgetSession(id)
        if (!detached) {
          const gone = [...approvals.values()].filter((a) => a.sessionId === id)
          for (const a of gone) approvals.delete(a.id)
          if (gone.length) send('approvals:changed', [...approvals.values()])
          // Drop per-session bookkeeping so these maps don't grow for the life of the app.
          reviewRounds.delete(id)
          lastCheckPrint.delete(id)
          budgetWarned.delete(id)
        }
        send('pty:exit', id, code)
        phone?.broadcast('status', { id, state: 'exited' })
      },
      onQuiet: (id) => tracker.quiet(id),
      onBusy: (id) => tracker.busy(id)
    },
    join(userData(), 'tmux.conf')
  )
  tracker = new SessionTracker(ptys, (channel, ...args) => {
    send(channel, ...args)
    if (channel === 'session:usage') onUsage(args[0] as string, args[1] as Usage)
  })
  checks = new ChecksRunner((r) => {
    send('check:update', r)
    if (r.state === 'fail' || r.state === 'error') {
      const info = ptys.get(r.sessionId)
      if (info) notify(`Checks failed: ${info.title}`, r.command, info.id)
    }
  })
  history = new History(join(userData(), 'history'))
  runs = new RunRecorder(
    (run, removedId) => send('run:update', run, removedId),
    (id) => tracker.promptOf(id)
  )
  tracker.onChange((s) => {
    phone?.broadcast('status', s)
    const info = ptys.get(s.id)
    if (!info) return
    const project = store.findProject(info.projectId)?.name ?? 'Project'
    if (s.state === 'waiting') notify(`${info.title} needs you`, `${project}: ${s.message ?? 'The agent is waiting for input.'}`, s.id, true)
    else if (s.state === 'done' && !chains.isRunning(s.id) && !info.reviewOf) notify(`${info.title} finished`, `${project}: ready for your next message.`, s.id)
    if (s.state === 'working') checks.cancel(s.id)
    if (s.state === 'done') void afterAgentFinished(info, s.exact)
    const recordable = info.kind === 'agent' && !info.reviewOf && !info.inReview && store.settings().runReview.record
    if (recordable && s.state === 'working') runs.start(info)
    if (recordable && (s.state === 'done' || s.state === 'idle'))
      void runs.finish(info.id).then((run) => {
        if (run && store.settings().runReview.autoExplain)
          void startRunReviewer(run.id, 'explain').catch((e) => log.warn('auto explain failed', e))
      })
  })
  chains = new ChainRunner({
    tracker,
    session: (id) => ptys.get(id),
    send: (sessionId, shortcut, args) => sendShortcut(sessionId, shortcut, args),
    emit: (p) => send('chain:progress', p)
  })
  updater = new Updater((s) => send('update:status', s))
  phone = new PhoneServer({
    projects: () => store.projects().map((p) => ({ id: p.id, name: p.name })),
    sessions: () => ptys.list(),
    status: (id) => tracker.get(id),
    usage: (id) => tracker.usageOf(id),
    lines: (id, n) => lastLines(ptys.tail(id), n),
    shortcuts: (sessionId) => {
      const s = ptys.get(sessionId)
      const p = s && store.findProject(s.projectId)
      if (!s || !p) return []
      const agent = store.settings().agents[s.agent]
      return listShortcuts(p.path, store.isTrusted(p.id)).filter((x) => (agent?.command ? x.kind !== 'shell' : x.kind === 'shell'))
    },
    send: (id, text) => ptys.sendLine(id, text),
    write: (id, data) => ptys.write(id, data),
    runShortcut: (id, shortcutId, args) => runShortcutById(id, shortcutId, args),
    token: () => store.getSecret('phoneToken') ?? '',
    readOnly: () => store.settings().phone.readOnly,
    requireApproval: () => store.settings().phone.requireApproval,
    deviceState: (id, name, ip) => phoneDeviceState(id, name, ip)
  })
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

function requireProject(id: string): Project {
  const p = store.findProject(id)
  if (!p) throw new Error('Unknown project.')
  return p
}

const rootsCache = new Map<string, { at: number; roots: string[] }>()
async function allowedRoots(project: Project): Promise<string[]> {
  const hit = rootsCache.get(project.id)
  if (hit && Date.now() - hit.at < 3000) return hit.roots
  const roots = [resolve(project.path)]
  for (const w of await G.listWorktrees(project.path).catch(() => [])) roots.push(resolve(w.path))
  rootsCache.set(project.id, { at: Date.now(), roots })
  return roots
}

async function requireInside(projectId: string, target: string): Promise<string> {
  const roots = await allowedRoots(requireProject(projectId))
  if (!roots.some((r) => isInside(r, target))) throw new Error('Path is outside the project.')
  return target
}

/** A git working folder (project root or worktree root) of this project. */
async function requireRoot(projectId: string, cwd: string): Promise<string> {
  const roots = await allowedRoots(requireProject(projectId))
  if (!roots.includes(resolve(cwd))) throw new Error('Not a folder of this project.')
  return cwd
}

function requireSession(id: string): SessionInfo {
  const s = ptys.get(id)
  if (!s) throw new Error('That terminal has closed.')
  return s
}

function addProject(path: string, origin?: string): Project {
  const existing = store.projects().find((p) => p.path === path)
  if (existing) return existing
  const project: Project = { id: randomUUID(), name: basename(path), path, origin, addedAt: Date.now() }
  store.addProject(project)
  watcher.watch(project.path)
  return project
}

function worktreesRoot(project: Project): string {
  return join(homedir(), '.pod', 'worktrees', `${slugify(project.name, 30)}-${project.id.slice(0, 6)}`)
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

interface StartOptions {
  worktree?: 'new' | string
  name?: string
  raceId?: string
  /** Typed into the agent once it is ready (e.g. the race prompt or "/aidd work-issue ADO-1"). */
  initialLine?: string
  /** Reviewer sessions: the session being reviewed. */
  reviewOf?: string
  /** Reviewer shown inside the code review screen for this run. */
  inReview?: string
  /** Session kind; security sessions run saved security actions. */
  kind?: SessionInfo['kind']
  /** Overrides the computed tab title. */
  title?: string
  /** Model id (Claude Code: --model). */
  model?: string
  /** Claude Code permission posture. */
  permissionMode?: 'default' | 'plan' | 'yolo'
  /** Profile this session was started from. */
  profileId?: string
}

async function startSession(projectId: string, agentKey: string, opts: StartOptions = {}): Promise<SessionInfo> {
  const project = requireProject(projectId)
  const settings = store.settings()
  const agent = settings.agents[agentKey]
  if (!agent) throw new Error(`Unknown agent "${agentKey}".`)
  let cwd = project.path
  let worktree: WorktreeInfo | undefined
  if (opts.worktree === 'new') {
    worktree = await G.addWorktree(
      project.path,
      worktreesRoot(project),
      slugify(opts.name || `${agentKey}-${Date.now().toString(36).slice(-4)}`)
    )
    cwd = worktree.path
    rootsCache.delete(projectId)
  } else if (opts.worktree) {
    const existing = (await G.listWorktrees(project.path)).find((w) => resolve(w.path) === resolve(opts.worktree!))
    if (!existing) throw new Error('That worktree no longer exists.')
    cwd = existing.path
    worktree = { path: existing.path, branch: existing.branch ?? 'detached', base: await G.currentBranch(project.path) }
  }
  const inContainer = !!project.containerImage && !!agent.command && process.platform !== 'win32'
  // Inside a container, hooks only reach Lorca with host networking (Linux).
  const hooks = agent.hooks === 'claude' && !!agent.command && (!inContainer || process.platform === 'linux')
  const baseCommand = buildAgentCommand(agent, { model: opts.model, permissionMode: opts.permissionMode })
  let command = hooks ? withHookSettings(baseCommand, hookSettingsFile()) : baseCommand
  if (inContainer)
    command = containerCommand({
      docker: settings.dockerCommand,
      image: project.containerImage!,
      sessionId: 'pending',
      cwd,
      repo: project.path,
      home: homedir(),
      files: hooks ? [hookSettingsFile()] : [],
      command,
      linux: process.platform === 'linux'
    })
  const sameKind = ptys.list().filter((s) => s.projectId === projectId && s.agent === agentKey).length
  const title = opts.title
    ? opts.title
    : opts.reviewOf
    ? `Reviewer · ${ptys.get(opts.reviewOf)?.title ?? ''}`
    : worktree
    ? `${agent.label} · ${worktree.branch.replace(/^pod\//, '')}`
    : sameKind
      ? `${agent.label} ${sameKind + 1}`
      : agent.label
  const info = ptys.create({
    projectId,
    cwd,
    agent: agentKey,
    title,
    // The container name needs the session id, which only exists once the session does.
    command: inContainer ? '' : command,
    kind: opts.kind ?? 'agent',
    persistent: settings.persistentSessions && !opts.reviewOf,
    hooks,
    worktree,
    raceId: opts.raceId,
    model: opts.model,
    profileId: opts.profileId
  })
  if (inContainer) {
    ptys.update(info.id, { container: true })
    setTimeout(() => ptys.sendLine(info.id, command.replace('--name pod-pending', `--name pod-${info.id.slice(0, 8)}`).replace('POD_SESSION_ID=pending', `POD_SESSION_ID=${info.id}`)), 200)
  }
  if (opts.reviewOf) ptys.update(info.id, { reviewOf: opts.reviewOf })
  if (opts.inReview) ptys.update(info.id, { inReview: opts.inReview })
  history.start({
    id: info.id,
    projectId,
    projectName: project.name,
    title: info.title,
    agent: agentKey,
    branch: worktree?.branch,
    cwd,
    startedAt: info.startedAt
  })
  watcher.watch(cwd)
  tracker.set(info.id, 'starting', false)
  if (info.persistent) store.saveSession(info)
  if (opts.initialLine) void typeWhenReady(info, opts.initialLine)
  return info
}

/** Waits for the agent to be ready for input, then types `line`. */
async function typeWhenReady(info: SessionInfo, line: string): Promise<void> {
  if (info.hooks) await tracker.waitFor(info.id, ['idle'], 30000).catch(() => undefined)
  else await new Promise((r) => setTimeout(r, 3500))
  // Give the TUI a moment to finish drawing its input box.
  await new Promise((r) => setTimeout(r, 700))
  ptys.sendLine(info.id, line.replace(/[\r\n]+/g, ' '))
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
  })
}

async function startRun(projectId: string, cwd: string): Promise<SessionInfo> {
  const project = requireProject(projectId)
  await requireRoot(projectId, cwd)
  const command = project.runCommand || detectRunCommand(cwd)
  if (!command) throw new Error('Lorca could not tell how to start this app. Set a run command for the project first.')
  const port = await freePort()
  const portArg = command.replace(/\$PORT\b/g, String(port))
  const info = ptys.create({
    projectId,
    cwd,
    agent: 'run',
    title: `Run · ${basename(cwd)}`,
    command: portArg,
    kind: 'run',
    persistent: false,
    hooks: false,
    env: { PORT: String(port) }
  })
  tracker.set(info.id, 'starting', false)
  return info
}

function sendShortcut(sessionId: string, shortcut: Shortcut, args: string): string {
  const session = requireSession(sessionId)
  const project = requireProject(session.projectId)
  const agent = store.settings().agents[session.agent] ?? { label: 'Shell', command: '', skillInvocation: 'prompt' as const }
  const line = renderShortcut(shortcut, agent, args ?? '', listSkills(project.path, store.isTrusted(project.id)))
  ptys.sendLine(sessionId, line)
  return line
}

async function runShortcutById(sessionId: string, shortcutId: string, args: string): Promise<string> {
  const session = requireSession(sessionId)
  if (session.overBudget)
    throw new Error('This agent reached its spending limit. Raise the limit in Settings, or type to it directly.')
  const project = requireProject(session.projectId)
  const all = listShortcuts(project.path, store.isTrusted(project.id))
  const shortcut = all.find((s) => s.id === shortcutId)
  if (!shortcut) throw new Error('Unknown shortcut.')
  if (shortcut.kind !== 'chain') {
    if (shortcut.presetArgs?.includes('{{lastRun}}')) {
      const run = runs.lastFinished(sessionId)
      if (!run) throw new Error('This agent has no finished run with changes yet.')
      return sendShortcut(sessionId, { ...shortcut, presetArgs: shortcut.presetArgs.replace('{{lastRun}}', `${run.before} ${run.after}`) }, args)
    }
    return sendShortcut(sessionId, shortcut, args)
  }
  const steps = (shortcut.steps ?? []).map((id) => all.find((s) => s.id === id))
  const missing = (shortcut.steps ?? []).filter((_, i) => !steps[i])
  if (missing.length) throw new Error(`This routine refers to shortcuts that do not exist: ${missing.join(', ')}`)
  if (steps.some((s) => s!.kind === 'chain')) throw new Error('A routine cannot contain another routine.')
  if (!session.hooks)
    send('toast', 'This agent has no hooks, so Lorca guesses when each step is finished from its output.')
  void chains.run(sessionId, shortcut, steps as Shortcut[], args)
  return `${shortcut.label}: ${steps.map((s) => s!.label).join(' → ')}`
}

// ---------------------------------------------------------------------------
// Races: one prompt, several agents, each on its own branch
// ---------------------------------------------------------------------------

async function startRace(projectId: string, prompt: string, agents: string[]): Promise<RaceInfo> {
  if (!prompt.trim()) throw new Error('Write the task for the agents first.')
  if (agents.length < 2) throw new Error('Pick at least two agents to compare.')
  if (agents.length > 6) throw new Error('Six agents at most.')
  const race: RaceInfo = { id: randomUUID(), projectId, prompt: prompt.trim(), sessionIds: [], candidates: [], createdAt: Date.now() }
  const slug = slugify(prompt, 24)
  const counts = new Map<string, number>()
  for (const agent of agents) {
    const n = (counts.get(agent) ?? 0) + 1
    counts.set(agent, n)
    const info = await startSession(projectId, agent, {
      worktree: 'new',
      name: `race-${slug}-${agent}${n > 1 ? `-${n}` : ''}`,
      raceId: race.id,
      initialLine: race.prompt
    })
    race.sessionIds.push(info.id)
    race.candidates.push({
      sessionId: info.id,
      title: info.title,
      branch: info.worktree!.branch,
      path: info.worktree!.path,
      base: info.worktree!.base
    })
    send('session:added', info)
  }
  store.saveRace(race)
  return race
}

async function compareRace(raceId: string): Promise<CandidateSummary[]> {
  const race = store.races().find((r) => r.id === raceId)
  if (!race) throw new Error('That comparison no longer exists.')
  const project = requireProject(race.projectId)
  const out: CandidateSummary[] = []
  for (const c of race.candidates ?? []) {
    if (!existsSync(c.path)) continue
    const base = c.base || (await G.currentBranch(project.path))
    const { files, commits } = await G.changesSince(c.path, base)
    out.push({
      sessionId: c.sessionId,
      title: c.title,
      branch: c.branch,
      path: c.path,
      files,
      commits,
      added: files.reduce((a, f) => a + f.added, 0),
      removed: files.reduce((a, f) => a + f.removed, 0)
    })
  }
  return out
}

/** Keeps one candidate; closes the others and removes their worktrees (their branches stay). */
async function pickRace(raceId: string, keepSessionId: string): Promise<void> {
  const race = store.races().find((r) => r.id === raceId)
  if (!race) throw new Error('That comparison no longer exists.')
  const project = requireProject(race.projectId)
  for (const c of race.candidates ?? []) {
    if (c.sessionId === keepSessionId) continue
    ptys.kill(c.sessionId)
    store.forgetSession(c.sessionId)
    if (existsSync(c.path)) {
      watcher.unwatch(c.path)
      await G.removeWorktree(project.path, c.path, true).catch(() => undefined)
    }
    send('session:removed', c.sessionId)
  }
  rootsCache.delete(project.id)
  store.removeRace(raceId)
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

/** Rethrows plain messages so the UI does not show Electron's wrapper text. */
function handle<A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>): void {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return await fn(...(args as A))
    } catch (err) {
      throw new Error((err as Error).message)
    }
  })
}

/** Tracks a phone device, recording an unknown one as pending and telling the desktop. */
function phoneDeviceState(id: string, name: string, ip: string): 'approved' | 'pending' | 'denied' {
  const known = store.phoneDevices().find((d) => d.id === id)
  if (known) {
    if (known.lastSeen < Date.now() - 10_000) store.savePhoneDevice({ ...known, lastSeen: Date.now(), ip, name })
    return known.approved ? 'approved' : 'denied'
  }
  if (!pendingPhoneDevices.has(id)) {
    const dev: PhoneDevice = { id, name, ip, approved: false, firstSeen: Date.now(), lastSeen: Date.now() }
    pendingPhoneDevices.set(id, dev)
    send('phone:pending', dev)
    notify('A phone wants to connect', `${name} (${ip}). Approve it in Lorca → Settings → Phone.`, undefined, true)
  }
  return 'pending'
}
const pendingPhoneDevices = new Map<string, PhoneDevice>()

async function phoneInfo(): Promise<{ running: boolean; urls: string[]; labels?: string[]; qr: string | null; error?: string }> {
  const s = store.settings().phone
  if (!s.enabled) return { running: false, urls: [], labels: [], qr: null }
  let token = store.getSecret('phoneToken')
  if (!token) {
    token = newPhoneToken()
    store.setSecret('phoneToken', token)
  }
  let error: string | undefined
  // Tailscale addresses (100.64.0.0/10) also work away from home; list them first.
  const isTailscale = (ip: string): boolean => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
  const ips = lanAddresses().sort((a, b) => Number(isTailscale(b)) - Number(isTailscale(a)))
  let tls: { key: string; cert: string } | undefined
  if (s.https) {
    try {
      const saved = store.getSecret('phoneTlsKey')
      const savedCert = store.getSecret('phoneTlsCert')
      if (saved && savedCert) tls = { key: saved, cert: savedCert }
      else {
        tls = makeSelfSigned(ips)
        store.setSecret('phoneTlsKey', tls.key)
        store.setSecret('phoneTlsCert', tls.cert)
      }
    } catch (e) {
      error = `Could not create an HTTPS certificate (${(e as Error).message}); serving over HTTP.`
    }
  }
  if (!phone.running || phone.port !== s.port || phone.https !== (!!tls && s.https)) {
    await phone.start(s.port, s.https ? tls : undefined).catch((e) => (error = `Could not listen on port ${s.port}: ${(e as Error).message}`))
  }
  const scheme = phone.https ? 'https' : 'http'
  const urls = ips.map((ip) => `${scheme}://${ip}:${s.port}/#t=${token}`)
  const labels = ips.map((ip) => (isTailscale(ip) ? 'Tailscale: works away from home' : 'Local network'))
  const qr = urls[0] ? await QRCode.toDataURL(urls[0], { margin: 1, width: 220 }) : null
  return { running: phone.running, urls, labels, qr, error }
}

function registerIpc(): void {
  // ---- projects ----
  const hasOwnActions = (path: string): boolean =>
    existsSync(join(path, '.pod', 'shortcuts.json')) ||
    existsSync(join(path, '.claude', 'commands')) ||
    existsSync(join(path, '.claude', 'skills'))
  handle('projects:list', () =>
    store.projects().map((p) => ({ ...p, missing: !existsSync(p.path), hasOwnActions: existsSync(p.path) && hasOwnActions(p.path) }))
  )
  handle('projects:setTrust', (id: string, trusted: boolean) => {
    const p = store.updateProject(id, { trusted })
    if (p) send('projects:changed')
    return p
  })
  handle('projects:openLocal', async () => {
    const res = await dialog.showOpenDialog(win!, { title: 'Open a project folder', properties: ['openDirectory'] })
    if (res.canceled || !res.filePaths[0]) return null
    return addProject(res.filePaths[0])
  })
  handle('projects:clone', async (url: string, parentDir: string) => {
    const target = await G.cloneRepo(url, parentDir, (line) => send('clone:progress', line))
    return addProject(target, url.trim())
  })
  handle('projects:remove', (id: string) => {
    const p = requireProject(id)
    ptys.killProject(id)
    watcher.unwatchUnder(p.path)
    store.removeProject(id)
  })
  handle('projects:update', (id: string, patch: Partial<Project>) => store.updateProject(id, patch))
  handle('projects:detectRun', async (id: string, cwd?: string) => {
    const p = requireProject(id)
    return detectRunCommand(cwd ? await requireRoot(id, cwd) : p.path)
  })
  handle('dialog:pickFolder', async (defaultPath?: string) => {
    const res = await dialog.showOpenDialog(win!, { defaultPath, properties: ['openDirectory', 'createDirectory'] })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })

  // ---- settings ----
  handle('settings:get', () => store.settings())
  handle('settings:update', async (patch: Partial<AppSettings>) => {
    const next = store.updateSettings(patch)
    if (patch.phone) {
      if (!next.phone.enabled) phone.stop()
      else await phoneInfo()
    }
    return next
  })
  handle('settings:setAzurePat', (token: string | null) => {
    store.setSecret('azurePat', token?.trim() || null)
    return store.settings()
  })
  handle('settings:testAzure', () => F.testAzure())
  handle('phone:info', () => phoneInfo())
  handle('phone:rotate', async () => {
    store.setSecret('phoneToken', newPhoneToken())
    return phoneInfo()
  })

  // ---- sessions ----
  // Output that arrived before the window existed (e.g. a reattached agent's screen).
  handle('pty:tail', (id: string) => ptys.tail(id))
  handle('sessions:list', () => {
    const live = ptys.list()
    const liveIds = new Set(live.map((s) => s.id))
    // Stopped sessions (process gone after a reboot) are kept as tabs with their scrollback.
    const stopped = store.savedSessions().filter((s) => s.stopped && !liveIds.has(s.id) && store.findProject(s.projectId))
    return [...live, ...stopped].map((s) => ({ info: s, status: tracker.get(s.id), usage: tracker.usageOf(s.id) }))
  })
  // The saved scrollback for a session, so a reopened tab shows what it showed before.
  handle('pty:restoreBuffer', (id: string) => ptys.scrollbackOf(id))
  handle('pty:revive', (id: string) => reviveSession(id))
  // ---- layout (focused project, active tab, split panes) ----
  handle('layout:get', () => store.layout())
  ipcMain.on('layout:save', (_e, patch: LayoutState) => store.saveLayout(patch))
  handle('app:quitCompletely', () => quitCompletely())
  // ---- agent orchestration ----
  handle('session:handoff', (fromId: string, toAgent: string, note?: string) => handoff(fromId, toAgent, note))
  handle('supervisor:start', (projectId: string, tasks: string[], agentKey: string) => startSupervisor(projectId, tasks, agentKey))
  // ---- local models (Ollama) ----
  handle('ollama:models', () => listOllamaModels())
  // ---- MCP servers per project (.mcp.json) ----
  handle('mcp:get', (projectId: string) => parseMcp(readMcpFile(requireProject(projectId))))
  handle('mcp:save', (projectId: string, servers: McpServer[]) => writeMcpFile(requireProject(projectId), servers))
  // ---- git blame ----
  handle('git:blame', async (projectId: string, path: string) => {
    const dir = requireProject(projectId).path
    const out = await G.git(dir, ['blame', '--line-porcelain', '--', path]).catch(() => '')
    return parseBlamePorcelain(out)
  })
  // ---- context pins + project memory ----
  handle('pins:list', (projectId: string) => store.pins(projectId))
  handle('pins:add', (projectId: string, label: string, text: string) => store.addPin(projectId, label, text))
  handle('pins:remove', (projectId: string, id: string) => store.removePin(projectId, id))
  handle('pins:inject', (sessionId: string) => {
    const s = requireSession(sessionId)
    const block = formatPins(store.pins(s.projectId))
    if (block) ptys.sendLine(sessionId, block.replace(/[\r\n]+/g, ' '))
    return !!block
  })
  handle('memory:get', (projectId: string) => readMemory(requireProject(projectId)))
  handle('memory:save', (projectId: string, text: string) => writeMemory(requireProject(projectId), text))
  // ---- tests on demand (reuses the project's check command) ----
  handle('tests:run', (sessionId: string) => runTests(sessionId))
  // ---- multi-file search and replace ----
  handle('search:find', (projectId: string, query: string, opts?: { regex?: boolean; caseSensitive?: boolean }) =>
    search(requireProject(projectId).path, query, opts)
  )
  handle('search:replace', (projectId: string, query: string, replacement: string, files: string[], opts?: { regex?: boolean; caseSensitive?: boolean }) =>
    replaceInFiles(requireProject(projectId).path, query, replacement, files, opts)
  )
  // ---- metrics dashboard + run timeline ----
  handle('metrics:get', (projectId?: string) =>
    computeMetrics(runs.list(projectId), {
      cost: (sid) => tracker.usageOf(sid)?.costUsd ?? 0,
      tokens: (sid) => ({ input: tracker.usageOf(sid)?.inputTokens ?? 0, output: tracker.usageOf(sid)?.outputTokens ?? 0 }),
      agent: (sid) => ptys.get(sid)?.agent ?? store.savedSessions().find((s) => s.id === sid)?.agent ?? 'agent'
    })
  )
  handle('runs:events', (runId: string): RunEvent[] => runs.get(runId)?.events ?? [])
  // ---- approvals ----
  handle('approvals:list', (): Approval[] => [...approvals.values()])
  handle('approvals:resolve', (id: string, approve: boolean) => resolveApproval(id, approve))
  handle('pty:create', (projectId: string, agentKey: string, opts?: StartOptions) => startSession(projectId, agentKey, opts))
  ipcMain.on('pty:write', (_e, id: string, data: string) => ptys.write(id, data))
  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => ptys.resize(id, cols, rows))
  handle('pty:kill', (id: string) => {
    chains.cancel(id)
    ptys.kill(id)
    store.forgetSession(id)
  })
  handle('pty:runShortcut', (sessionId: string, shortcutId: string, args: string) => runShortcutById(sessionId, shortcutId, args))
  handle('pty:sendText', (sessionId: string, text: string) => {
    requireSession(sessionId)
    ptys.sendLine(sessionId, text.replace(/[\r\n]+/g, ' '))
  })
  handle('chain:cancel', (sessionId: string) => chains.cancel(sessionId))
  handle('session:usage', (id: string) => tracker.refreshUsage(id))
  handle('project:usage', async (projectId: string) => {
    let total = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, turns: 0, costUsd: 0 }
    for (const s of ptys.list().filter((x) => x.projectId === projectId)) {
      const u = tracker.usageOf(s.id)
      if (u) total = addUsage(total, u) as typeof total
    }
    return total
  })
  handle('run:start', (projectId: string, cwd: string) => startRun(projectId, cwd))

  // ---- races ----
  handle('race:start', (projectId: string, prompt: string, agents: string[]) => startRace(projectId, prompt, agents))
  handle('race:list', (projectId: string) => store.races().filter((r) => r.projectId === projectId))
  handle('race:compare', (raceId: string) => compareRace(raceId))
  handle('race:diff', async (raceId: string, sessionId: string, file: string) => {
    const race = store.races().find((r) => r.id === raceId)
    const c = race?.candidates?.find((x) => x.sessionId === sessionId)
    if (!race || !c) throw new Error('Unknown candidate.')
    if (!existsSync(c.path)) throw new Error('That candidate\'s worktree was removed.')
    const base = c.base || (await G.currentBranch(requireProject(race.projectId).path))
    return G.diffSince(c.path, base, file)
  })
  handle('race:pick', (raceId: string, keep: string) => pickRace(raceId, keep))
  handle('race:forget', (raceId: string) => store.removeRace(raceId))

  // ---- worktrees ----
  handle('worktrees:list', async (projectId: string) => {
    const project = requireProject(projectId)
    const main = resolve(project.path)
    return (await G.listWorktrees(project.path))
      .filter((w) => resolve(w.path) !== main && !w.bare)
      .map((w) => ({ path: w.path, branch: w.branch ?? 'detached', base: '' }))
  })
  handle('worktrees:remove', async (projectId: string, path: string, force: boolean) => {
    const project = requireProject(projectId)
    await requireRoot(projectId, path)
    if (resolve(path) === resolve(project.path)) throw new Error('Refusing to remove the main checkout.')
    for (const s of ptys.list()) if (resolve(s.cwd) === resolve(path)) ptys.kill(s.id)
    watcher.unwatch(path)
    await G.removeWorktree(project.path, path, force)
    rootsCache.delete(projectId)
  })
  handle('worktree:merge', async (projectId: string, cwd: string, base: string) => {
    const project = requireProject(projectId)
    await requireRoot(projectId, cwd)
    if (resolve(cwd) === resolve(project.path)) throw new Error('This is the main checkout; there is nothing to merge.')
    const st = await G.status(cwd)
    if (st.files.some((f) => !f.untracked)) throw new Error('Commit the worktree changes first; only commits are merged.')
    // Merge gate: when enabled, the project's tests must pass in the worktree before merging.
    if (store.settings().gateMerge) {
      const command = project.checkCommand || detectCheckCommand(cwd)
      if (command) {
        const r = await checks.run(`gate-${Date.now()}`, cwd, command)
        if (r.state !== 'pass')
          throw new Error(`Merge blocked: tests did not pass in the worktree (\`${command}\`). Fix them, or turn off the merge gate in Settings → Review & limits.`)
      }
    }
    return G.mergeInto(project.path, base || (await G.currentBranch(project.path)), st.branch)
  })

  // ---- git ----
  handle('git:status', async (projectId: string, cwd: string) => G.status(await requireRoot(projectId, cwd)))
  handle('git:diff', async (projectId: string, cwd: string, file: string, staged: boolean, untracked: boolean) =>
    G.diffFile(await requireRoot(projectId, cwd), file, { staged, untracked })
  )
  handle('git:stage', async (projectId: string, cwd: string, files: string[]) => G.stage(await requireRoot(projectId, cwd), files))
  handle('git:unstage', async (projectId: string, cwd: string, files: string[]) =>
    G.unstage(await requireRoot(projectId, cwd), files)
  )
  handle('git:discard', async (projectId: string, cwd: string, files: { path: string; untracked: boolean }[]) =>
    G.discard(await requireRoot(projectId, cwd), files)
  )
  handle('git:commit', async (projectId: string, cwd: string, message: string) =>
    G.commit(await requireRoot(projectId, cwd), message)
  )
  handle('git:push', async (projectId: string, cwd: string, force?: boolean) => {
    const dir = await requireRoot(projectId, cwd)
    if (!force) await guardSecrets(dir)
    return G.push(dir, force ? { POD_SKIP_SECRET_CHECK: '1' } : undefined)
  })
  handle('git:scanOutgoing', async (projectId: string, cwd: string) => scanDiff(await G.outgoingDiff(await requireRoot(projectId, cwd))))
  handle('git:ahead', async (projectId: string, cwd: string, base: string) =>
    G.commitsAhead(await requireRoot(projectId, cwd), base)
  )
  handle('git:pr', async (projectId: string, cwd: string, base: string, force?: boolean) => {
    const project = requireProject(projectId)
    const dir = await requireRoot(projectId, cwd)
    if (!force) await guardSecrets(dir)
    const res = await F.createPullRequest(dir, base || (await G.currentBranch(project.path)), force)
    if (!res.created) await shell.openExternal(res.url)
    return res
  })

  // ---- work items & review ----
  handle('forge:workItems', async (projectId: string) => F.listWorkItems(requireProject(projectId).path))
  handle('forge:startWorkItem', (projectId: string, item: WorkItem, agentKey?: string) => startWorkItem(projectId, item, agentKey))
}

async function startWorkItem(projectId: string, item: WorkItem, agentKey?: string): Promise<SessionInfo> {
  {
    const settings = store.settings()
    const agentId = agentKey || settings.defaultAgent
    const agent = settings.agents[agentId]
    const slash = agent?.skillInvocation === 'slash'
    const line =
      item.source === 'azure'
        ? slash
          ? `/aidd work-issue ADO-${item.id}`
          : `Implement Azure DevOps work item ${item.id} ("${item.title}") following the aidd skill: read the item, implement it with tests, and open a pull request linked to AB#${item.id}.`
        : `Work on GitHub issue #${item.id} ("${item.title}"). Read it with "gh issue view ${item.id}", implement it with tests, commit, and open a pull request that closes #${item.id}.`
    return startSession(projectId, agentId, {
      worktree: 'new',
      name: `${item.source === 'azure' ? 'ado' : 'gh'}-${item.id}-${slugify(item.title, 30)}`,
      initialLine: line
    })
  }
}

function registerForgeIpc(): void {
  handle('forge:review', async (projectId: string, cwd: string) => F.pullRequestForBranch(await requireRoot(projectId, cwd)))

  // ---- files ----
  handle('fs:list', async (projectId: string, dir: string) => listDir(await requireInside(projectId, dir)))
  handle('fs:open', async (projectId: string, path: string) => shell.openPath(await requireInside(projectId, path)))
  handle('fs:reveal', async (projectId: string, path: string) => shell.showItemInFolder(await requireInside(projectId, path)))
  handle('fs:watch', async (projectId: string, root: string) => watcher.watch(await requireRoot(projectId, root)))
  handle('fs:read', async (projectId: string, path: string) => {
    const p = await requireInside(projectId, path)
    const info = await fsStat(p)
    if (info.size > 5 * 1024 * 1024) throw new Error('This file is larger than 5 MB; open it in your own editor.')
    const buf = await readFile(p)
    if (buf.subarray(0, 8000).includes(0)) throw new Error('This looks like a binary file.')
    return { content: buf.toString('utf8'), mtimeMs: info.mtimeMs }
  })
  handle('fs:write', async (projectId: string, path: string, content: string, expectedMtimeMs?: number) => {
    const p = await requireInside(projectId, path)
    if (expectedMtimeMs !== undefined && existsSync(p)) {
      const now = (await fsStat(p)).mtimeMs
      if (Math.abs(now - expectedMtimeMs) > 1) throw new Error('The file changed on disk since you opened it (maybe the agent edited it). Reload it first.')
    }
    await writeFile(p, content, 'utf8')
    return (await fsStat(p)).mtimeMs
  })

  // ---- skills & shortcuts ----
  handle('skills:list', (projectId?: string) => listSkills(projectId ? requireProject(projectId).path : undefined, projectId ? store.isTrusted(projectId) : true))
  handle('skills:bundled', () => listBundledSkills())
  handle('skills:install', (names: string[] | 'all', overwrite: boolean) => installBundledSkills(names, overwrite))
  handle('skills:create', (n: NewSkill & { projectId?: string }) =>
    createSkill({ ...n, projectPath: n.projectId ? requireProject(n.projectId).path : undefined })
  )
  handle('shortcuts:list', (projectId?: string) => listShortcuts(projectId ? requireProject(projectId).path : undefined, projectId ? store.isTrusted(projectId) : true))
  handle('shortcuts:editUserFile', () => {
    const file = userShortcutsPath()
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(
        file,
        JSON.stringify(
          {
            shortcuts: [
              {
                id: 'my-example',
                label: 'Explain this repo',
                category: 'Mine',
                kind: 'prompt',
                value: 'Give me a 10-line tour of this repository: what it does and where the entry points are.'
              }
            ]
          },
          null,
          2
        )
      )
    }
    return shell.openPath(file)
  })

  // ---- misc ----
  handle('shell:openExternal', (url: string) => {
    if (/^https?:\/\//i.test(url)) return shell.openExternal(url)
  })
  handle('update:status', () => updater.status)
  handle('update:check', () => updater.check())
  handle('update:install', () => updater.install())
  handle('app:info', () => ({ version: app.getVersion(), packaged: app.isPackaged, platform: process.platform }))
}

// ---------------------------------------------------------------------------
// Window & lifecycle
// ---------------------------------------------------------------------------

function createWindow(): void {
  win = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0d1117',
    title: 'Lorca',
    icon: join(app.isPackaged ? join(process.resourcesPath, 'resources') : join(app.getAppPath(), 'resources'), 'icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  // Block navigation away from the app, but allow reloading it (used when switching language).
  win.webContents.on('will-navigate', (e, url) => {
    const strip = (u: string): string => u.split('#')[0]
    if (!win || strip(url) !== strip(win.webContents.getURL())) e.preventDefault()
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
  win.on('closed', () => (win = null))
  // If the interface process dies, bring it back; agents keep running in the main process.
  win.webContents.on('render-process-gone', (_e, details) => {
    log.error('renderer gone', details)
    if (details.reason !== 'clean-exit' && win && !win.isDestroyed()) setTimeout(() => win?.reload(), 500)
  })
  win.webContents.on('unresponsive', () => log.warn('window unresponsive'))
}

/** Reattaches to agents that kept running in tmux while Lorca was closed. */
async function restoreSessions(): Promise<void> {
  const hostIds = new Set(host ? await host.list() : [])
  // Compute the live tmux set once, so restoring N tabs spawns one subprocess, not N.
  const aliveTmux = ptys.aliveTmux()
  for (const s of store.savedSessions()) {
    const project = store.findProject(s.projectId)
    if (!project) {
      // The project is gone, so the tab has nowhere to live. kill() also clears scrollback.
      store.forgetSession(s.id)
      ptys.kill(s.id)
      continue
    }
    if (ptys.reattach(s, hostIds, aliveTmux)) {
      store.saveSession({ ...s, stopped: false })
      watcher.watch(s.cwd)
      tracker.set(s.id, 'idle', false)
      continue
    }
    // The daemon or agent is gone (e.g. a reboot), but Orca keeps the tab: it reopens
    // showing the saved scrollback with a new prompt, and the agent can be re-run.
    store.saveSession({ ...s, stopped: true })
    if (existsSync(s.cwd)) watcher.watch(s.cwd)
  }
}

/** Restarts a stopped session in place (same tab/id), as a fresh shell in its folder. */
function reviveSession(id: string): SessionInfo {
  const live = ptys.get(id)
  if (live) return live
  const saved = store.savedSessions().find((s) => s.id === id)
  if (!saved) throw new Error('That session is no longer available.')
  const project = store.findProject(saved.projectId)
  if (!project) throw new Error('That project is no longer open.')
  const cwd = existsSync(saved.cwd) ? saved.cwd : project.path
  const info = ptys.reopen({ ...saved, cwd })
  if (info.persistent) store.saveSession(info)
  else store.forgetSession(id)
  watcher.watch(cwd)
  tracker.set(info.id, 'idle', false)
  history.start({
    id: info.id,
    projectId: project.id,
    projectName: project.name,
    title: info.title,
    agent: info.agent,
    branch: info.worktree?.branch,
    cwd,
    startedAt: info.startedAt
  })
  send('session:update', info)
  return info
}

app.setName('Lorca')
if (process.platform === 'win32') app.setAppUserModelId('dev.lorca.app')

// One Lorca per user: a second copy would fight over agents, hooks and settings.
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}
app.on('second-instance', () => {
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})

/**
 * Electron's default menu binds Ctrl+R (reload), Ctrl+W (close) and similar keys, which a
 * terminal needs (reverse search, delete word). Windows/Linux get no menu at all; macOS keeps
 * the standard Cmd-based menu, which does not clash with terminal Ctrl keys.
 */
function setupMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
    return
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { label: 'Quit Lorca Completely…', accelerator: 'CommandOrControl+Shift+Q', click: () => void quitCompletely() },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' }
        ]
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          { role: 'toggleDevTools' }
        ]
      },
      { role: 'windowMenu' }
    ])
  )
}

app.whenReady().then(async () => {
  initLog(join(userData(), 'logs', 'pod.log'))
  setupMenu()
  log.info(`Lorca ${app.getVersion()} starting on ${process.platform} ${process.arch}`)
  writeFileSync(hookSettingsFile(), JSON.stringify(claudeHookSettings(), null, 2))
  initCore()
  await configureBackend()
  await hookServer.start().catch((e) => log.error('Hook server failed to start', e))
  registerIpc()
  registerForgeIpc()
  registerExtraIpc()
  registerRunIpc()
  registerSecurityIpc()
  for (const p of store.projects()) {
    if (existsSync(p.path) && statSync(p.path).isDirectory()) watcher.watch(p.path)
  }
  await restoreSessions()
  createWindow()
  applyBackgroundSettings()
  if (store.settings().phone.enabled) void phoneInfo()
  if (store.settings().autoUpdate && updater.available()) setTimeout(() => void updater.check(), 10000)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

let quitting = false
let hardQuit = false
function shutdown(): void {
  if (quitting) return
  quitting = true
  log.info(hardQuit ? 'Lorca quitting completely' : 'Lorca quitting')
  autopilot?.stop()
  scheduler?.stop()
  history?.stop()
  tray?.destroy()
  if (hardQuit) {
    // Stop every agent for good and clear the saved tabs, so nothing reattaches next launch.
    ptys?.killAll()
    for (const s of store.savedSessions()) store.forgetSession(s.id)
  } else {
    // Normal quit: tmux/host sessions keep running so agents survive in the background.
    ptys?.detachAll()
  }
  watcher.closeAll()
  hookServer.stop()
  phone?.stop()
}

/** "Quit Completely": confirm, then stop all agents and close every tab, unlike a background quit. */
async function quitCompletely(): Promise<void> {
  const res = await dialog.showMessageBox(win ?? undefined!, {
    type: 'warning',
    buttons: ['Quit and stop agents', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: 'Quit Lorca completely?',
    detail:
      'This stops every running agent and closes all terminal tabs. Your worktrees stay in place. A normal quit leaves agents running in the background so they reattach next time.'
  })
  if (res.response !== 0) return
  hardQuit = true
  app.quit()
}

app.on('window-all-closed', () => {
  // macOS keeps the app (and its agents) alive without windows; so does "keep in background".
  if (process.platform !== 'darwin' && !store.settings().keepInBackground) {
    shutdown()
    app.quit()
  }
})
app.on('before-quit', shutdown)

// ---------------------------------------------------------------------------
// v4: reliability, agent quality, automation
// ---------------------------------------------------------------------------

process.on('uncaughtException', (e) => log.error('uncaught', e))
process.on('unhandledRejection', (e) => log.error('unhandled rejection', e))

/** Picks where persistent agents run. Windows has no tmux, so it uses Lorca's own terminal host. */
async function configureBackend(): Promise<void> {
  const s = store.settings()
  let backend: 'tmux' | 'host' | 'none' = 'none'
  if (s.persistentSessions && s.terminalBackend !== 'none') {
    if (s.terminalBackend === 'host') backend = 'host'
    else if (s.terminalBackend === 'tmux') backend = tmuxAvailable() ? 'tmux' : 'host'
    else backend = process.platform === 'win32' || !tmuxAvailable() ? 'host' : 'tmux'
  }
  // Sessions saved on the host must be reachable even if the preference changed since.
  const needHost = backend === 'host' || store.savedSessions().some((x) => x.backend === 'host')
  if (needHost) {
    host = new HostClient(userData(), join(__dirname, 'ptyHost.js'))
    try {
      await host.start()
      ptys.host = host
    } catch (e) {
      log.error('terminal host failed', e)
      host = null
      if (backend === 'host') backend = 'none'
    }
  }
  ptys.backend = backend
  log.info(`terminal backend: ${backend}`)
}

class SecretsError extends Error {}
async function guardSecrets(cwd: string): Promise<void> {
  const findings = scanDiff(await G.outgoingDiff(cwd)).filter((f) => f.strong)
  if (findings.length) throw new SecretsError(`SECRETS:${JSON.stringify(findings.slice(0, 20))}`)
}

function onUsage(id: string, u: Usage): void {
  const info = ptys.get(id)
  if (!info || u.costUsd === undefined) return
  const s = store.settings()
  const project = store.findProject(info.projectId)
  const projectCost = ptys
    .list()
    .filter((x) => x.projectId === info.projectId)
    .reduce((a, x) => a + (tracker.usageOf(x.id)?.costUsd ?? 0), 0)
  const sessionLevel = budgetLevel(u.costUsd, s.budget.perSessionUsd)
  const projectLevel = budgetLevel(projectCost, project?.budgetUsd)
  const level = sessionLevel === 'over' || projectLevel === 'over' ? 'over' : sessionLevel === 'warn' || projectLevel === 'warn' ? 'warn' : 'ok'
  if (level === 'ok' || budgetWarned.get(id) === level) return
  budgetWarned.set(id, level)
  const which = sessionLevel !== 'ok' ? `this agent ($${u.costUsd.toFixed(2)} of $${s.budget.perSessionUsd})` : `${project?.name} ($${projectCost.toFixed(2)} of $${project?.budgetUsd})`
  if (level === 'warn') {
    send('toast', `Spending: ${which} is at 80% of its limit.`)
    notify('Spending limit at 80%', which, id)
    return
  }
  notify('Spending limit reached', which, id, true)
  send('toast', `Spending limit reached for ${which}.${s.budget.action === 'interrupt' ? ' Lorca interrupted the agent.' : ''}`)
  if (s.budget.action === 'interrupt') {
    ptys.write(id, '\x1b')
    chains.cancel(id)
    send('session:update', ptys.update(id, { overBudget: true }))
  }
}

/** Fingerprint of a folder's state, so checks and reviews run once per change. */
async function fingerprint(cwd: string): Promise<string> {
  const head = (await G.git(cwd, ['rev-parse', 'HEAD']).catch(() => '')).trim()
  const st = await G.git(cwd, ['status', '--porcelain']).catch(() => '')
  const diff = await G.git(cwd, ['diff', 'HEAD']).catch(() => '')
  return `${head}|${st}|${diff.length}|${diff.slice(0, 2000)}`
}

async function afterAgentFinished(info: SessionInfo, exact: boolean): Promise<void> {
  if (info.kind !== 'agent') return
  if (info.reviewOf) {
    // Reviewers inside the code review screen stay open; the user decides what to send back.
    if (exact && !info.inReview) await deliverReview(info)
    return
  }
  const project = store.findProject(info.projectId)
  if (!project) return
  const print = await fingerprint(info.cwd)
  const base = (await G.git(project.path, ['rev-parse', 'HEAD']).catch(() => '')).trim()
  const changed = !print.startsWith(`${base}|`) || !/\|\|0\|$/.test(print)
  if (project.checksOnFinish && changed && store.isTrusted(project.id) && lastCheckPrint.get(info.id) !== print) {
    const cmd = project.checkCommand || detectCheckCommand(info.cwd)
    if (cmd) {
      lastCheckPrint.set(info.id, print)
      void checks.run(info.id, info.cwd, cmd)
    }
  }
  const ar = store.settings().autoReview
  if (ar.enabled && exact && changed && (reviewRounds.get(info.id) ?? 0) < ar.maxRounds) {
    await startReview(info.id).catch((e) => log.warn('auto review failed', e))
  }
}

/** The locally installed Ollama models, for the model picker. Empty if Ollama is absent. */
async function listOllamaModels(): Promise<string[]> {
  try {
    const res = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(2500) })
    if (!res.ok) return []
    const data = (await res.json()) as { models?: { name?: string }[] }
    return (data.models ?? []).map((m) => m.name).filter((n): n is string => !!n)
  } catch {
    return []
  }
}

/** Reads a project's .mcp.json (the MCP servers its agents can use), or '{}' if absent. */
function readMcpFile(project: Project): string {
  try {
    return readFileSync(join(project.path, '.mcp.json'), 'utf8')
  } catch {
    return '{}'
  }
}
function writeMcpFile(project: Project, servers: McpServer[]): void {
  const file = join(project.path, '.mcp.json')
  const existing = readMcpFile(project)
  writeFileSync(file, serializeMcp(servers, existing))
  send('fs:changed', project.path)
}

/** The project's memory file (CLAUDE.md), which agents read as standing instructions. */
function memoryPath(project: Project): string {
  return join(project.path, 'CLAUDE.md')
}
function readMemory(project: Project): string {
  try {
    return readFileSync(memoryPath(project), 'utf8')
  } catch {
    return ''
  }
}
function writeMemory(project: Project, text: string): void {
  writeFileSync(memoryPath(project), text)
  send('fs:changed', project.path)
}

/** Runs the project's check/test command in a session's folder and badges the tab. */
async function runTests(sessionId: string): Promise<CheckResult> {
  const s = requireSession(sessionId)
  const project = requireProject(s.projectId)
  const command = project.checkCommand || detectCheckCommand(s.cwd)
  if (!command) throw new Error('No test or check command is set for this project. Add one in Project settings.')
  if (ptys.get(sessionId)) send('session:update', ptys.update(sessionId, { testStatus: 'running' }))
  const r = await checks.run(sessionId, s.cwd, command)
  if (ptys.get(sessionId)) send('session:update', ptys.update(sessionId, { testStatus: r.state === 'pass' ? 'pass' : 'fail' }))
  return r
}

/**
 * Supervisor fan-out: starts one agent per subtask, each in its own worktree, primed with
 * that subtask. Returns the created sessions so the UI can show them side by side.
 */
async function startSupervisor(projectId: string, tasks: string[], agentKey: string): Promise<SessionInfo[]> {
  requireProject(projectId)
  const clean = tasks.map((t) => t.trim()).filter(Boolean).slice(0, 12)
  if (!clean.length) throw new Error('Give at least one subtask, one per line.')
  const made: SessionInfo[] = []
  for (const [i, task] of clean.entries()) {
    const info = await startSession(projectId, agentKey, {
      worktree: 'new',
      initialLine: task,
      title: `Sub ${i + 1}: ${task.slice(0, 24)}`
    })
    send('session:added', info)
    made.push(info)
  }
  return made
}

/** Starts a new agent that picks up where another left off, with its diff and summary. */
async function handoff(fromId: string, toAgent: string, note?: string): Promise<SessionInfo> {
  const from = requireSession(fromId)
  const run = runs.lastFinished(fromId)
  let files: { path: string; status: string; added?: number; removed?: number }[] = run?.files ?? []
  if (!files.length) {
    // No recorded run: fall back to the working-tree changes in the folder.
    try {
      files = (await G.status(from.cwd)).files.map((f) => ({ path: f.path, status: f.status.trim() || 'M' }))
    } catch {
      files = []
    }
  }
  const summary = await tracker.lastAnswer(fromId).catch(() => undefined)
  const prompt = buildHandoffPrompt({ from: from.title, files, summary: summary || undefined, note })
  const info = await startSession(from.projectId, toAgent, {
    worktree: from.worktree ? from.cwd : undefined,
    initialLine: prompt,
    title: `Handoff · ${store.settings().agents[toAgent]?.label ?? toAgent}`
  })
  send('session:added', info)
  return info
}

async function startReview(targetId: string): Promise<SessionInfo> {
  const target = requireSession(targetId)
  if (target.reviewOf) throw new Error('This is already a reviewer.')
  if (ptys.list().some((s) => s.reviewOf === targetId)) throw new Error('A review of this agent is already running.')
  const s = store.settings()
  const agentKey = s.autoReview.agent
  const agent = s.agents[agentKey]
  if (!agent?.command || agent.hooks !== 'claude')
    throw new Error('The reviewer must be an agent with hooks (Claude Code), so Lorca can read its review. Change it in Settings → Agents.')
  reviewRounds.set(targetId, (reviewRounds.get(targetId) ?? 0) + 1)
  const line =
    agent.skillInvocation === 'slash'
      ? '/review-changes'
      : 'Review the changes on this branch (committed and uncommitted) for bugs first, then security, tests and design. Report findings with file:line. Do not edit files.'
  const info = await startSession(target.projectId, agentKey, {
    worktree: target.worktree ? target.cwd : undefined,
    initialLine: line,
    reviewOf: targetId
  })
  send('session:added', info)
  return info
}

async function deliverReview(reviewer: SessionInfo): Promise<void> {
  const target = reviewer.reviewOf ? ptys.get(reviewer.reviewOf) : undefined
  const text = await tracker.lastAnswer(reviewer.id)
  if (!target || !text) return
  const flat = text.replace(/\s+/g, ' ').trim().slice(0, 6000)
  ptys.sendLine(
    target.id,
    `A second agent reviewed your changes. Fix what you agree with and briefly explain anything you disagree with. Review: ${flat}`
  )
  notify(`Review sent to ${target.title}`, flat.slice(0, 140), target.id)
  ptys.kill(reviewer.id)
  send('session:removed', reviewer.id)
}

function trayIcon(): Electron.NativeImage {
  // A 16x16 rounded green square, matching the app's mark.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect x="2" y="2" width="12" height="12" rx="3" fill="#7ee0c3"/></svg>`
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
}

function applyBackgroundSettings(): void {
  const s = store.settings()
  try {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: s.startAtLogin, openAsHidden: true })
  } catch (e) {
    log.warn('login item', e)
  }
  if (s.keepInBackground && !tray) {
    tray = new Tray(trayIcon())
    tray.setToolTip('Lorca')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Lorca', click: () => (win ? win.show() : createWindow()) },
        { type: 'separator' },
        { label: 'Quit (leave agents running)', click: () => app.quit() },
        { label: 'Quit Completely (stop agents)…', click: () => void quitCompletely() }
      ])
    )
    tray.on('click', () => (win ? win.show() : createWindow()))
  } else if (!s.keepInBackground && tray) {
    tray.destroy()
    tray = null
  }
}

function automationDeps(): ConstructorParameters<typeof Autopilot>[0] {
  return {
    workItems: (project) => F.listWorkItems(project.path),
    startWorkItem: async (projectId, item, agent) => {
      const info = await startWorkItem(projectId, item, agent)
      send('session:added', info)
      return info
    },
    pullRequest: (cwd) => F.pullRequestForBranch(cwd),
    session: (id) => ptys.get(id),
    status: (id) => tracker.get(id),
    sendText: (id, text) => ptys.sendLine(id, text),
    notify: (t, b, id) => notify(t, b, id),
    startSession: async (projectId, agent, worktree) => {
      const info = await startSession(projectId, agent, worktree ? { worktree: 'new', name: `scheduled-${Date.now().toString(36).slice(-5)}` } : {})
      send('session:added', info)
      return info
    },
    runShortcut: (sessionId, shortcutId) => runShortcutById(sessionId, shortcutId, ''),
    waitReady: async (info) => {
      if (info.hooks) await tracker.waitFor(info.id, ['idle'], 30000).catch(() => undefined)
      else await new Promise((r) => setTimeout(r, 3500))
      await new Promise((r) => setTimeout(r, 700))
    },
    emit: (projectId, items) => send('autopilot:update', projectId, items)
  }
}

function registerExtraIpc(): void {
  autopilot = new Autopilot(automationDeps())
  scheduler = new Scheduler(automationDeps())

  // ---- checks ----
  handle('checks:all', () => checks.all())
  handle('checks:run', async (sessionId: string) => {
    const info = requireSession(sessionId)
    const project = requireProject(info.projectId)
    const cmd = project.checkCommand || detectCheckCommand(info.cwd)
    if (!cmd) throw new Error('Lorca could not tell how to check this project. Set a check command in Project settings.')
    return checks.run(sessionId, info.cwd, cmd)
  })
  handle('checks:detect', async (projectId: string) => detectCheckCommand(requireProject(projectId).path))
  handle('race:rank', async (raceId: string) => {
    const list = await compareRace(raceId)
    return rankCandidates(list.map((c) => ({ ...c, check: checks.get(c.sessionId)?.state }))).map((c) => c.sessionId)
  })

  // ---- review by a second agent ----
  handle('review:start', (sessionId: string) => startReview(sessionId))

  // ---- permissions ----
  handle('permissions:get', (projectId: string) => readPermissions(requireProject(projectId).path))
  handle('permissions:set', (projectId: string, rules: PermissionRules) => writePermissions(requireProject(projectId).path, rules))
  handle('permissions:presets', () => PERMISSION_PRESETS)

  // ---- autopilot & schedules ----
  handle('autopilot:items', (projectId: string) => autopilot.items(requireProject(projectId).id))
  handle('autopilot:tick', async (projectId: string) => {
    if (!store.isTrusted(projectId))
      throw new Error("Trust this project before using Autopilot: it would run the repo's own skills and commands unattended.")
    await autopilot.tick(requireProject(projectId).id, true)
    return autopilot.items(projectId)
  })
  handle('autopilot:forget', (projectId: string, itemId: string) => autopilot.forget(projectId, itemId))
  handle('schedule:run', async (id: string) => (await scheduler.run(id)).id)
  handle('schedule:save', (list: Schedule[]) => store.updateSettings({ schedules: list }))

  // ---- history ----
  handle('history:list', () => history.list())
  handle('history:read', (id: string) => history.read(id))
  handle('history:search', (q: string) => history.search(q))
  handle('history:remove', (ids: string[]) => history.remove(ids.filter((id) => !ptys.get(id))))

  // ---- diagnostics ----
  const doctor = (): ReturnType<typeof runDoctor> =>
    runDoctor(store.settings(), {
      backend: ptys.backend,
      azure: () => F.testAzure(),
      hookRoundTrip: async () => {
        // A fake session id: the server answers 204 without changing anything.
        const res = await fetch(`http://127.0.0.1:${hookServer.port}/hook/00000000-0000-0000-0000-000000000000/Stop`, {
          method: 'POST',
          headers: { 'x-pod-token': readFileSync(join(homedir(), '.pod', 'hook-token'), 'utf8') }
        })
        return res.status === 204
      }
    })
  handle('doctor:run', () => doctor())
  handle('diagnostics:copy', async () => {
    const s = store.settings()
    const results = await doctor()
    const text = [
      `Lorca ${app.getVersion()} · Electron ${process.versions.electron} · ${process.platform} ${process.arch}`,
      `Terminal backend: ${ptys.backend} · Agents open: ${ptys.list().length} · Projects: ${store.projects().length}`,
      `Agents: ${Object.entries(s.agents).map(([k, a]) => `${k}=${a.command || 'shell'}${a.hooks ? '+hooks' : ''}`).join(', ')}`,
      '',
      ...results.map((r) => `${r.ok ? 'OK  ' : r.optional ? 'OFF ' : 'FAIL'} ${r.name}: ${r.detail}`),
      '',
      '--- last log lines ---',
      logTail(150)
    ].join('\n')
    clipboard.writeText(text)
    return text
  })
  handle('logs:open', () => {
    const f = logFile()
    if (f) shell.showItemInFolder(f)
  })

  // ---- safety ----
  handle('git:installHook', async (projectId: string) => {
    const project = requireProject(projectId)
    const hooksDir = (await G.git(project.path, ['rev-parse', '--git-path', 'hooks'])).trim()
    const dir = resolve(project.path, hooksDir)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'pre-push')
    if (existsSync(file) && !readFileSync(file, 'utf8').includes('Installed by Lorca'))
      throw new Error('This repository already has its own pre-push hook; Lorca did not replace it.')
    writeFileSync(file, prePushHook(), { mode: 0o755 })
    return file
  })

  // ---- push notifications ----
  handle('push:test', async () => {
    const p = store.settings().push
    await sendPush(p.server, p.topic, 'Lorca', 'Test notification: push works.')
  })

  // ---- command bar ----
  handle('fs:files', async (projectId: string, root: string) => {
    const dir = await requireRoot(projectId, root)
    const out = await G.git(dir, ['ls-files', '--cached', '--others', '--exclude-standard']).catch(() => '')
    return out.split('\n').filter(Boolean).slice(0, 20000)
  })

  handle('app:applyBackground', () => applyBackgroundSettings())
}

// ---------------------------------------------------------------------------
// Code review of agent runs
// ---------------------------------------------------------------------------

export type ReviewAction = 'explain' | 'bugs' | 'security' | 'tests' | 'simplify' | 'ask'

function reviewLine(action: ReviewAction, before: string, after: string, slash: boolean, question?: string): string {
  const range = `the change between git trees ${before} and ${after} (see it with: git diff ${before} ${after})`
  const noEdit = 'Do not edit any file.'
  switch (action) {
    case 'explain':
      return slash
        ? `/explain-run ${before} ${after}`
        : `Follow the explain-run skill for ${range}: summary, file-by-file explanation, risks, how to check it. ${noEdit}`
    case 'bugs':
      return `Look only for bugs in ${range}. For each one: file:line, why it is wrong, and the fix. Say so if you find none. ${noEdit}`
    case 'security':
      return `Review ${range} for security problems only: secrets, injection, unsafe input handling, missing auth checks, risky dependencies. For each: file:line, the risk, the fix. ${noEdit}`
    case 'tests':
      return `Which tests are missing for ${range}? List the cases worth testing, most important first, and sketch each test. ${noEdit}`
    case 'simplify':
      return `Could ${range} be simpler or clearer? Suggest concrete improvements with file:line, only where they clearly help. ${noEdit}`
    case 'ask':
      return `About ${range}: ${(question ?? '').replace(/\s+/g, ' ').trim()} ${noEdit}`
  }
}

/** Opens (or reuses) the reviewer agent of a run inside the code review screen and gives it a task. */
async function startRunReviewer(runId: string, action: ReviewAction, question?: string): Promise<SessionInfo> {
  const run = runs.get(runId)
  if (!run?.after) throw new Error('That run no longer exists.')
  if (action === 'ask' && !question?.trim()) throw new Error('Write your question first.')
  const s = store.settings()
  const agentKey = s.autoReview.agent in s.agents ? s.autoReview.agent : s.defaultAgent
  const agent = s.agents[agentKey]
  const line = reviewLine(action, run.before, run.after, agent?.skillInvocation === 'slash', question)
  const existing = ptys.list().find((x) => x.inReview === runId)
  if (existing) {
    ptys.sendLine(existing.id, line)
    return existing
  }
  const project = requireProject(run.projectId)
  const info = await startSession(run.projectId, agentKey, {
    worktree: resolve(run.cwd) !== resolve(project.path) ? run.cwd : undefined,
    initialLine: line,
    reviewOf: run.sessionId,
    inReview: runId
  })
  send('session:added', info)
  return info
}

function registerUiIpc(): void {
  // ---- phone devices ----
  handle('phone:devices', () => {
    const saved = store.phoneDevices()
    const savedIds = new Set(saved.map((d) => d.id))
    const pending = [...pendingPhoneDevices.values()].filter((d) => !savedIds.has(d.id))
    return { devices: saved, pending }
  })
  handle('phone:approve', (id: string) => {
    const dev = pendingPhoneDevices.get(id) ?? store.phoneDevices().find((d) => d.id === id)
    if (!dev) throw new Error('That device is no longer waiting.')
    store.savePhoneDevice({ ...dev, approved: true, lastSeen: Date.now() })
    pendingPhoneDevices.delete(id)
    return store.phoneDevices()
  })
  handle('phone:deny', (id: string) => {
    const dev = pendingPhoneDevices.get(id) ?? store.phoneDevices().find((d) => d.id === id)
    if (dev) store.savePhoneDevice({ ...dev, approved: false, lastSeen: Date.now() })
    pendingPhoneDevices.delete(id)
    return store.phoneDevices()
  })
  handle('phone:forget', (id: string) => {
    store.removePhoneDevice(id)
    pendingPhoneDevices.delete(id)
    return store.phoneDevices()
  })
  // ---- secret / encryption status ----
  handle('security:status', () => ({
    encryptionAvailable: store.encryptionAvailable(),
    hasObfuscatedSecret: store.hasObfuscatedSecret(),
    secretCount: store.listSecretKeys().length,
    updatesSigned: updater.available(),
    packaged: app.isPackaged
  }))
  handle('security:clearTokens', () => {
    store.clearAllSecrets()
    // Turn the phone server off too; it would otherwise re-pair with a fresh token.
    store.updateSettings({ phone: { ...store.settings().phone, enabled: false } })
    phone.stop()
    send('toast', 'All saved tokens were removed, and phone access was turned off.')
    return true
  })
  handle('session:rename', (id: string, title: string) => {
    const t = String(title).replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!t) throw new Error('Give the tab a name.')
    const info = ptys.update(id, { title: t })
    if (!info) throw new Error('That terminal has closed.')
    if (info.persistent) store.saveSession(info)
    history.update(id, { title: t })
    send('session:update', info)
    return info
  })
  handle('clipboard:read', () => clipboard.readText())
  handle('clipboard:write', (text: string) => clipboard.writeText(String(text)))
  handle('window:zoom', (dir: 'in' | 'out' | 'reset') => {
    if (!win) return 1
    const z = win.webContents.getZoomFactor()
    const next = dir === 'reset' ? 1 : Math.min(2, Math.max(0.6, Math.round((z + (dir === 'in' ? 0.1 : -0.1)) * 10) / 10))
    win.webContents.setZoomFactor(next)
    return next
  })
  handle('window:devtools', () => win?.webContents.toggleDevTools())
  handle('renderer:error', (message: string, stack?: string) => log.error('renderer', message, stack ?? ''))
  // Which agent commands can actually start (first word found on PATH).
  handle('agents:available', async () => {
    const out: Record<string, boolean> = {}
    const finder = process.platform === 'win32' ? 'where' : 'which'
    for (const [key, a] of Object.entries(store.settings().agents)) {
      const bin = a.command.trim().split(/\s+/)[0]
      if (!bin) {
        out[key] = true
        continue
      }
      if (/[\\/]/.test(bin)) {
        out[key] = existsSync(bin)
        continue
      }
      out[key] = await new Promise<boolean>((res) =>
        execFile(finder, [bin], { windowsHide: true, timeout: 4000 }, (err) => res(!err))
      )
    }
    return out
  })
}

function registerRunIpc(): void {
  registerUiIpc()
  handle('runs:list', (projectId?: string) => runs.list(projectId))
  handle('runs:diff', (id: string, file: string) => runs.diff(id, file))
  handle('runs:revert', (id: string) => runs.revert(id))
  handle('runs:commit', (id: string, message: string) => runs.commit(id, message))
  handle('runs:mark', (id: string, reviewed: boolean) => runs.update(id, { reviewed }))
  handle('runs:report', async (id: string) => {
    const run = runs.get(id)
    if (!run) throw new Error('That run no longer exists.')
    const project = store.findProject(run.projectId)
    const md = buildRunReport(run, { project: project?.name })
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: 'Export run report',
      defaultPath: `run-${run.sessionTitle.replace(/[^\w-]+/g, '-')}-${new Date(run.startedAt).toISOString().slice(0, 10)}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    })
    if (res.canceled || !res.filePath) return null
    writeFileSync(res.filePath, md)
    return res.filePath
  })
  handle('runs:remove', (id: string) => {
    for (const r of ptys.list().filter((x) => x.inReview === id)) {
      ptys.kill(r.id)
      send('session:removed', r.id)
    }
    return runs.remove(id)
  })
  handle('runs:last', (sessionId: string) => runs.lastFinished(sessionId) ?? null)
  handle('runs:reviewer', (runId: string, action: ReviewAction, question?: string) => startRunReviewer(runId, action, question))
  handle('runs:sendAnswer', async (runId: string) => {
    const run = runs.get(runId)
    const reviewer = ptys.list().find((x) => x.inReview === runId)
    if (!run || !reviewer) throw new Error('Open the reviewer first.')
    const target = ptys.get(run.sessionId)
    if (!target) throw new Error('The agent that made this run has closed.')
    const text = await tracker.lastAnswer(reviewer.id)
    if (!text) throw new Error('Lorca cannot read this reviewer\'s answer (it needs an agent with hooks, like Claude Code). Copy it from the terminal instead.')
    ptys.sendLine(target.id, `A reviewer looked at your last run. Act on what you agree with and briefly say why for anything you reject. Review: ${text.replace(/\s+/g, ' ').trim().slice(0, 6000)}`)
    return target.id
  })
}

// ---------------------------------------------------------------------------
// Security review session: saved actions that run over the project
// ---------------------------------------------------------------------------

/** Waits until a fresh agent is ready for its first line. */
async function ensureReady(info: SessionInfo): Promise<void> {
  if (info.hooks) await tracker.waitFor(info.id, ['idle', 'done'], 30000).catch(() => undefined)
  else await new Promise((r) => setTimeout(r, 3500))
  await new Promise((r) => setTimeout(r, 400))
}

/** Finds the project's security session, or starts one. */
async function securitySession(projectId: string): Promise<SessionInfo> {
  const existing = ptys.list().find((s) => s.projectId === projectId && s.kind === 'security')
  if (existing) return existing
  const settings = store.settings()
  const agentKey = settings.security.agent in settings.agents ? settings.security.agent : settings.defaultAgent
  const info = await startSession(projectId, agentKey, { kind: 'security', title: 'Security' })
  send('session:added', info)
  await ensureReady(info)
  return info
}

async function runSecurityAction(projectId: string, actionId: string, opts: { target?: string; sessionId?: string }): Promise<SessionInfo> {
  const project = requireProject(projectId)
  const sec = store.settings().security
  const action = sec.actions.find((a) => a.id === actionId)
  if (!action) throw new Error('Unknown security action.')
  let target = (opts.target ?? '').trim()
  if (action.kind === 'dynamic') {
    if (!target) throw new Error('Enter the target of the scan first.')
    const authorized = sec.authorizedTargets[projectId] ?? []
    if (!authorized.includes(target))
      throw new Error('AUTH-NEEDED:' + target)
  }
  const session = opts.sessionId && ptys.get(opts.sessionId)?.kind === 'security' ? ptys.get(opts.sessionId)! : await securitySession(projectId)
  if (chains.isRunning(session.id)) throw new Error('A security action is already running in this session.')
  const reportPath = reportPathFor(sec.reportDir)
  const steps = buildSecuritySteps(action, reportPath, target)
  const chain: Shortcut = { id: `sec-${action.id}`, label: action.label, category: 'Security', kind: 'chain', value: '', steps: steps.map((x) => x.id) }
  await ensureReady(session)
  void chains.run(session.id, chain, steps, target)
  send('toast', `Security: "${action.label}" is running in the ${project.name} security session.`)
  return session
}

function registerSecurityIpc(): void {
  handle('security:get', () => store.settings().security)
  handle('security:save', (patch: Partial<AppSettings['security']>) => store.updateSettings({ security: { ...store.settings().security, ...patch } }).security)
  handle('security:session', (projectId: string) => {
    const existing = ptys.list().find((s) => s.projectId === requireProject(projectId).id && s.kind === 'security')
    return existing ?? null
  })
  handle('security:run', (projectId: string, actionId: string, opts: { target?: string; sessionId?: string }) => runSecurityAction(projectId, actionId, opts ?? {}))
  handle('security:authorize', (projectId: string, target: string) => {
    requireProject(projectId)
    const sec = store.settings().security
    const t = target.trim()
    if (!t) throw new Error('No target given.')
    const list = sec.authorizedTargets[projectId] ?? []
    if (!list.includes(t)) sec.authorizedTargets[projectId] = [...list, t]
    store.updateSettings({ security: sec })
    return sec.authorizedTargets[projectId]
  })
  handle('security:reports', async (projectId: string) => {
    const project = requireProject(projectId)
    const dir = join(project.path, store.settings().security.reportDir)
    if (!existsSync(dir)) return []
    const { readdir, stat: fstat } = await import('node:fs/promises')
    const names = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.md'))
    const out: { name: string; path: string; mtimeMs: number }[] = []
    for (const n of names) {
      const full = join(dir, n)
      out.push({ name: n, path: full, mtimeMs: (await fstat(full)).mtimeMs })
    }
    return out.sort((a, b) => b.mtimeMs - a.mtimeMs)
  })
}
