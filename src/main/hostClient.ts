import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { log } from './log'

/** The subset of node-pty's IPty that PtyManager uses. */
export interface PtyLike {
  onData(cb: (d: string) => void): void
  onExit(cb: (e: { exitCode: number }) => void): void
  write(d: string): void
  resize(cols: number, rows: number): void
  kill(): void
}

class RemotePty implements PtyLike {
  dataCbs: ((d: string) => void)[] = []
  exitCbs: ((e: { exitCode: number }) => void)[] = []
  constructor(
    private client: HostClient,
    readonly id: string
  ) {}
  onData(cb: (d: string) => void): void {
    this.dataCbs.push(cb)
  }
  onExit(cb: (e: { exitCode: number }) => void): void {
    this.exitCbs.push(cb)
  }
  write(data: string): void {
    this.client.send({ t: 'write', id: this.id, data })
  }
  resize(cols: number, rows: number): void {
    this.client.send({ t: 'resize', id: this.id, cols, rows })
  }
  kill(): void {
    this.client.send({ t: 'kill', id: this.id })
  }
  /** Stops listening without ending the remote terminal (Lorca is quitting). */
  detach(): void {
    this.client.forget(this.id)
    for (const cb of this.exitCbs) cb({ exitCode: 0 })
  }
}

/** Connects to (and if needed starts) the terminal host process. */
export class HostClient {
  private sock: Socket | null = null
  private queue: string[] = []
  private ptys = new Map<string, RemotePty>()
  private listWaiters: ((ids: string[]) => void)[] = []
  private socketPath: string
  private tokenFile: string

  constructor(
    private userData: string,
    private hostScript: string
  ) {
    this.socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\pod-host-${userInfo().username.replace(/[^A-Za-z0-9_-]/g, '')}`
        : join(userData, 'pty-host.sock')
    this.tokenFile = join(userData, 'pty-host.token')
  }

  get connected(): boolean {
    return !!this.sock
  }

  async start(): Promise<void> {
    if (!existsSync(this.tokenFile)) writeFileSync(this.tokenFile, randomBytes(24).toString('hex'), { mode: 0o600 })
    if (await this.tryConnect()) return
    const child = spawn(process.execPath, [this.hostScript, this.socketPath, this.tokenFile], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    })
    child.unref()
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 150))
      if (await this.tryConnect()) return
    }
    throw new Error('Could not start Lorca\'s terminal host.')
  }

  private tryConnect(): Promise<boolean> {
    return new Promise((resolve) => {
      const sock = connect(this.socketPath)
      let buf = ''
      let ready = false
      sock.setEncoding('utf8')
      sock.on('connect', () => sock.write(JSON.stringify({ t: 'hello', token: readFileSync(this.tokenFile, 'utf8').trim() }) + '\n'))
      sock.on('data', (chunk: string) => {
        buf += chunk
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          let msg: Record<string, unknown>
          try {
            msg = JSON.parse(line)
          } catch {
            continue
          }
          if (msg.t === 'ready' && !ready) {
            ready = true
            this.sock = sock
            for (const q of this.queue.splice(0)) sock.write(q)
            resolve(true)
          } else this.onMessage(msg)
        }
      })
      sock.on('error', () => !ready && resolve(false))
      sock.on('close', () => {
        if (!ready) return resolve(false)
        this.sock = null
        log.warn('Terminal host connection closed')
        for (const p of [...this.ptys.values()]) for (const cb of p.exitCbs) cb({ exitCode: -1 })
        this.ptys.clear()
      })
    })
  }

  private onMessage(msg: Record<string, unknown>): void {
    const id = String(msg.id ?? '')
    const p = this.ptys.get(id)
    if (msg.t === 'data' || msg.t === 'replay') p?.dataCbs.forEach((cb) => cb(String(msg.data)))
    else if (msg.t === 'exit') {
      this.ptys.delete(id)
      p?.exitCbs.forEach((cb) => cb({ exitCode: Number(msg.code) }))
    } else if (msg.t === 'list') this.listWaiters.splice(0).forEach((w) => w((msg.ids as string[]) ?? []))
  }

  send(msg: object): void {
    const line = JSON.stringify(msg) + '\n'
    if (this.sock) this.sock.write(line)
    else this.queue.push(line)
  }

  forget(id: string): void {
    this.ptys.delete(id)
  }

  spawn(id: string, file: string, args: string[], cwd: string, env: Record<string, string>): PtyLike {
    const p = new RemotePty(this, id)
    this.ptys.set(id, p)
    this.send({ t: 'create', id, file, args, cwd, env, cols: 120, rows: 32 })
    return p
  }

  attach(id: string): PtyLike {
    const p = new RemotePty(this, id)
    this.ptys.set(id, p)
    this.send({ t: 'attach', id })
    return p
  }

  list(): Promise<string[]> {
    if (!this.sock) return Promise.resolve([])
    return new Promise((resolve) => {
      this.listWaiters.push(resolve)
      this.send({ t: 'list' })
      setTimeout(() => resolve([]), 2000)
    })
  }

  /** Lorca is quitting: keep the host and its terminals running. */
  detachAll(): void {
    for (const p of [...this.ptys.values()]) p.detach()
    this.sock?.end()
    this.sock = null
  }
}
