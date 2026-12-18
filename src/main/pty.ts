import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import * as pty from 'node-pty'
import type { SessionInfo } from '@shared/types'
import type { HostClient, PtyLike } from './hostClient'
import * as scrollback from './scrollback'

interface Session {
  info: SessionInfo
  proc: PtyLike
  lastData: number
  /** Start of the current burst of output, or 0 when quiet. */
  burstStart: number
  lastInput: number
  /** Set when Lorca detaches from a tmux session on purpose (quit), so the session is not forgotten. */
  detaching: boolean
  /** Recent output, ANSI stripped later by consumers (phone page, run URL detection). */
  tail: string
}

export interface PtyEvents {
  onData(id: string, data: string): void
  /** `detached` is true when Lorca let go of a tmux session that keeps running. */
  onExit(id: string, code: number, detached: boolean): void
  /** No hooks: the session printed for a while and has now been quiet. */
  onQuiet(id: string, workedMs: number): void
  onBusy(id: string): void
}

const QUIET_MS = 3000
const MIN_WORK_MS = 4000
const TAIL_BYTES = 64 * 1024

export interface CreateOptions {
  projectId: string
  cwd: string
  agent: string
  title: string
  /** Full command typed into the shell once it starts; empty for a plain shell. */
  command: string
  kind: 'agent' | 'run' | 'security'
  persistent: boolean
  hooks: boolean
  worktree?: SessionInfo['worktree']
  raceId?: string
  env?: Record<string, string>
  model?: string
  profileId?: string
}

function shellFor(): { file: string; args: string[] } {
  if (platform() === 'win32') return { file: 'powershell.exe', args: ['-NoLogo'] }
  return { file: process.env.SHELL || '/bin/bash', args: ['-l'] }
}

let tmuxChecked: boolean | null = null
export function tmuxAvailable(): boolean {
  if (tmuxChecked !== null) return tmuxChecked
  if (platform() === 'win32') return (tmuxChecked = false)
  try {
    execFileSync('tmux', ['-V'], { stdio: 'ignore', timeout: 3000 })
    tmuxChecked = true
  } catch {
    tmuxChecked = false
  }
  return tmuxChecked
}

const TMUX_SOCKET = 'pod'
const tmuxName = (id: string): string => `pod-${id}`

export class PtyManager {
  private sessions = new Map<string, Session>()
  private ticker: NodeJS.Timeout

  /** Set when the terminal host backend is in use. */
  host: HostClient | null = null
  /** Which backend new persistent sessions use. */
  backend: 'tmux' | 'host' | 'none' = 'none'

  constructor(
    private events: PtyEvents,
    private tmuxConf: string
  ) {
    writeFileSync(
      tmuxConf,
      [
        'set -g status off',
        'set -g mouse on',
        'set -g history-limit 50000',
        'set -s escape-time 0',
        'set -g default-terminal "xterm-256color"',
        'set -ga terminal-overrides ",xterm-256color:Tc"',
        'set -g set-titles off',
        'setw -g aggressive-resize on',
        'set -g destroy-unattached off',
        ''
      ].join('\n')
    )
    this.ticker = setInterval(() => this.checkQuiet(), 1000)
    this.applyTmuxConf()
  }

  /** A tmux server that is already running ignores -f; load Lorca's settings into it. */
  private applyTmuxConf(): void {
    if (!tmuxAvailable()) return
    try {
      execFileSync('tmux', ['-L', TMUX_SOCKET, 'source-file', this.tmuxConf], { stdio: 'ignore', timeout: 3000 })
    } catch {
      /* no server yet: -f applies when it starts */
    }
  }

  /** Names of tmux sessions Lorca started that are still alive. */
  aliveTmux(): Set<string> {
    if (!tmuxAvailable()) return new Set()
    try {
      const out = execFileSync('tmux', ['-L', TMUX_SOCKET, 'list-sessions', '-F', '#{session_name}'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 3000
      })
      return new Set(out.split('\n').filter(Boolean))
    } catch {
      return new Set()
    }
  }

  /**
   * Restarts a session whose process died while Lorca was closed, reusing its id so the tab
   * and layout stay put. Starts a plain shell in the same folder - a new prompt under the
   * saved scrollback, as Orca does; the agent is the user's to re-run.
   */
  reopen(prev: SessionInfo): SessionInfo {
    const backend = prev.persistent && this.backend !== 'none' ? this.backend : undefined
    const info: SessionInfo = {
      ...prev,
      startedAt: Date.now(),
      persistent: !!backend,
      backend,
      stopped: false
    }
    const env: Record<string, string> = {
      POD_SESSION_ID: info.id,
      HOME: process.env.HOME ?? homedir(),
      PATH: process.env.PATH ?? ''
    }
    let proc: PtyLike
    if (info.backend === 'tmux') {
      const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`])
      proc = this.spawn('tmux', ['-L', TMUX_SOCKET, '-f', this.tmuxConf, 'new-session', '-A', '-s', tmuxName(info.id), '-c', info.cwd, ...envArgs], info.cwd, env)
      setTimeout(() => this.applyTmuxConf(), 300)
    } else if (info.backend === 'host' && this.host) {
      const { file, args } = shellFor()
      const full = { ...process.env, ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>
      proc = this.host.spawn(info.id, file, args, info.cwd, full)
    } else {
      const { file, args } = shellFor()
      proc = this.spawn(file, args, info.cwd, env)
    }
    this.track(info, proc)
    return info
  }

  create(o: CreateOptions): SessionInfo {
    const id = randomUUID()
    const info: SessionInfo = {
      id,
      projectId: o.projectId,
      agent: o.agent,
      title: o.title,
      cwd: o.cwd,
      worktree: o.worktree,
      kind: o.kind,
      startedAt: Date.now(),
      persistent: o.persistent && this.backend !== 'none',
      backend: o.persistent && this.backend !== 'none' ? this.backend : undefined,
      hooks: o.hooks,
      raceId: o.raceId,
      model: o.model,
      profileId: o.profileId
    }
    // A tmux server keeps the environment it was started with; pass what the agent and
    // its hooks rely on explicitly, so they see this Lorca's HOME and PATH.
    const env: Record<string, string> = {
      POD_SESSION_ID: id,
      HOME: process.env.HOME ?? homedir(),
      PATH: process.env.PATH ?? '',
      ...o.env
    }
    let proc: PtyLike
    if (info.backend === 'tmux') {
      const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`])
      proc = this.spawn('tmux', ['-L', TMUX_SOCKET, '-f', this.tmuxConf, 'new-session', '-A', '-s', tmuxName(id), '-c', o.cwd, ...envArgs], o.cwd, env)
    } else if (info.backend === 'host' && this.host) {
      const { file, args } = shellFor()
      const full = { ...process.env, ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>
      proc = this.host.spawn(id, file, args, o.cwd, full)
    } else {
      const { file, args } = shellFor()
      proc = this.spawn(file, args, o.cwd, env)
    }
    this.track(info, proc)
    if (info.backend === 'tmux') setTimeout(() => this.applyTmuxConf(), 300)
    // Start the agent inside the shell, so quitting the agent drops back to a prompt.
    if (o.command) setTimeout(() => proc.write(`${o.command}\r`), info.persistent ? 400 : 150)
    return info
  }

  /**
   * Reattaches to a tmux session from a previous run. Returns false if it is gone.
   * Pass `aliveTmux` (from one aliveTmux() call) when restoring many sessions, so the
   * whole restore spawns a single `tmux list-sessions` instead of one per session.
   */
  reattach(info: SessionInfo, hostIds: Set<string>, aliveTmux?: Set<string>): boolean {
    if (!info.persistent) return false
    const backend = info.backend ?? 'tmux'
    if (backend === 'host') {
      if (!this.host || !hostIds.has(info.id)) return false
      this.track(info, this.host.attach(info.id))
      return true
    }
    const alive = aliveTmux ?? this.aliveTmux()
    if (!alive.has(tmuxName(info.id))) return false
    // tmux kept running while Lorca was closed, so its own history holds the output we
    // missed. Pull it in as the restored scrollback before attaching for live use.
    const captured = this.captureTmux(info.id)
    if (captured) scrollback.seed(info.id, captured)
    const proc = this.spawn('tmux', ['-L', TMUX_SOCKET, '-f', this.tmuxConf, 'attach-session', '-t', tmuxName(info.id)], info.cwd, {})
    this.track(info, proc)
    return true
  }

  /** The scrollback tmux is holding for a session (with colors), or '' if unavailable. */
  private captureTmux(id: string): string {
    if (!tmuxAvailable()) return ''
    try {
      return execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-peJ', '-S', '-3000', '-t', tmuxName(id)], {
        encoding: 'utf8',
        timeout: 3000,
        maxBuffer: 8 * 1024 * 1024
      })
    } catch {
      return ''
    }
  }

  private spawn(file: string, args: string[], cwd: string, env: Record<string, string>): PtyLike {
    return pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: 120,
      rows: 32,
      cwd,
      env: { ...process.env, ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>
    })
  }

  private track(info: SessionInfo, proc: PtyLike): void {
    const session: Session = { info, proc, lastData: 0, burstStart: 0, lastInput: 0, detaching: false, tail: '' }
    this.sessions.set(info.id, session)
    proc.onData((d) => {
      const now = Date.now()
      if (!session.burstStart) {
        session.burstStart = now
        this.events.onBusy(info.id)
      }
      session.lastData = now
      // Trim lazily past a high-water mark so bursts don't re-slice 64 KB on every chunk.
      session.tail += d
      if (session.tail.length > TAIL_BYTES * 2) session.tail = session.tail.slice(-TAIL_BYTES)
      if (info.persistent) scrollback.append(info.id, d)
      this.events.onData(info.id, d)
    })
    proc.onExit(({ exitCode }) => {
      this.sessions.delete(info.id)
      this.events.onExit(info.id, exitCode, session.detaching)
    })
  }

  private checkQuiet(): void {
    const now = Date.now()
    for (const s of this.sessions.values()) {
      if (!s.burstStart || now - s.lastData < QUIET_MS) continue
      const worked = s.lastData - s.burstStart
      // If output stopped right after the user's last keystroke, it was just echo.
      const echoOnly = s.lastData - s.lastInput < 1500
      s.burstStart = 0
      if (worked >= MIN_WORK_MS && !echoOnly) this.events.onQuiet(s.info.id, worked)
    }
  }

  write(id: string, data: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    s.lastInput = Date.now()
    s.proc.write(data)
  }

  /**
   * Types a line and presses Enter. The short gap lets agent TUIs take the text as typed
   * input before the submit key arrives.
   */
  sendLine(id: string, line: string): boolean {
    const s = this.sessions.get(id)
    if (!s) return false
    s.lastInput = Date.now()
    s.proc.write(line)
    setTimeout(() => s.proc.write('\r'), 60)
    return true
  }

  resize(id: string, cols: number, rows: number): void {
    if (cols > 0 && rows > 0) this.sessions.get(id)?.proc.resize(cols, rows)
  }

  /** Ends the session for good, including its tmux session. */
  kill(id: string): void {
    const s = this.sessions.get(id)
    if (s?.info.backend === 'tmux' || (!s && tmuxAvailable())) {
      try {
        execFileSync('tmux', ['-L', TMUX_SOCKET, 'kill-session', '-t', tmuxName(id)], { stdio: 'ignore', timeout: 3000 })
      } catch {
        /* already gone */
      }
    }
    scrollback.clear(id)
    if (!s) return
    this.sessions.delete(id)
    try {
      s.proc.kill()
    } catch {
      /* already gone */
    }
  }

  /** Ends every live session for good (Quit Completely). */
  killAll(): void {
    for (const s of this.list()) this.kill(s.id)
  }

  update(id: string, patch: Partial<SessionInfo>): SessionInfo | undefined {
    const s = this.sessions.get(id)
    if (!s) return undefined
    Object.assign(s.info, patch)
    return s.info
  }

  get(id: string): SessionInfo | undefined {
    return this.sessions.get(id)?.info
  }

  tail(id: string): string {
    const t = this.sessions.get(id)?.tail ?? ''
    return t.length > TAIL_BYTES ? t.slice(-TAIL_BYTES) : t
  }

  list(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => s.info)
  }

  killProject(projectId: string): void {
    for (const s of this.list()) if (s.projectId === projectId) this.kill(s.id)
  }

  /** On quit: tmux sessions keep running, everything else ends. */
  detachAll(): void {
    clearInterval(this.ticker)
    for (const s of [...this.sessions.values()]) {
      if (s.info.backend === 'tmux') {
        s.detaching = true
        try {
          s.proc.kill()
        } catch {
          /* ignore */
        }
      } else if (s.info.backend === 'host') s.detaching = true
      else this.kill(s.info.id)
    }
    this.host?.detachAll()
    // Make sure the last output is on disk so the next launch can show it.
    scrollback.flush()
  }

  /** The saved scrollback for a session (survives restarts and reboots). */
  scrollbackOf(id: string): string {
    return scrollback.read(id)
  }
}
