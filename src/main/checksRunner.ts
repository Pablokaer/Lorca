import { spawn, type ChildProcess } from 'node:child_process'
import type { CheckResult } from '@shared/types'
import { log } from './log'

const TIMEOUT_MS = 15 * 60_000
const MAX_OUTPUT = 400_000

/** Runs a project's check command (tests, lint) in a session's folder, one run per session at a time. */
export class ChecksRunner {
  private results = new Map<string, CheckResult>()
  private running = new Map<string, ChildProcess>()

  constructor(private emit: (r: CheckResult) => void) {}

  get(sessionId: string): CheckResult | undefined {
    return this.results.get(sessionId)
  }

  all(): CheckResult[] {
    return [...this.results.values()]
  }

  cancel(sessionId: string): void {
    const p = this.running.get(sessionId)
    if (!p) return
    this.running.delete(sessionId)
    killTree(p)
  }

  run(sessionId: string, cwd: string, command: string): Promise<CheckResult> {
    this.cancel(sessionId)
    const startedAt = Date.now()
    const result: CheckResult = { sessionId, cwd, command, state: 'running', output: '', startedAt }
    this.results.set(sessionId, result)
    this.emit(result)
    return new Promise((resolve) => {
      const child = spawn(command, {
        cwd,
        shell: true,
        env: { ...process.env, CI: '1', FORCE_COLOR: '0' },
        windowsHide: true,
        detached: process.platform !== 'win32'
      })
      this.running.set(sessionId, child)
      let out = ''
      const add = (b: Buffer): void => {
        out = (out + b.toString('utf8')).slice(-MAX_OUTPUT)
      }
      child.stdout?.on('data', add)
      child.stderr?.on('data', add)
      const timer = setTimeout(() => {
        out += `\n[Lorca stopped the check after ${TIMEOUT_MS / 60000} minutes]`
        killTree(child)
      }, TIMEOUT_MS)
      const finish = (state: CheckResult['state']): void => {
        clearTimeout(timer)
        if (this.running.get(sessionId) !== child) return resolve(this.results.get(sessionId)!)
        this.running.delete(sessionId)
        const r: CheckResult = { ...result, state, output: out, durationMs: Date.now() - startedAt }
        this.results.set(sessionId, r)
        this.emit(r)
        log.info(`checks ${state} for ${sessionId} (${command}) in ${r.durationMs}ms`)
        resolve(r)
      }
      child.on('error', (e) => {
        out += `\n${e.message}`
        finish('error')
      })
      child.on('close', (code) => finish(code === 0 ? 'pass' : 'fail'))
    })
  }

  forget(sessionId: string): void {
    this.cancel(sessionId)
    this.results.delete(sessionId)
  }
}

function killTree(p: ChildProcess): void {
  try {
    if (process.platform === 'win32' && p.pid) spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true })
    else if (p.pid) process.kill(-p.pid, 'SIGTERM')
  } catch {
    try {
      p.kill()
    } catch {
      /* already gone */
    }
  }
}
