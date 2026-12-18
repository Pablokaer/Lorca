/**
 * Lorca's terminal host: a small background process (Electron in Node mode) that owns the
 * agents' terminals so they keep running when Lorca's window process quits. Used on Windows,
 * where tmux is not available, and anywhere the "host" terminal backend is chosen.
 *
 * Protocol: newline-delimited JSON over a local socket (Unix socket / Windows named pipe).
 */
import { createServer, type Socket } from 'node:net'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import * as pty from 'node-pty'

const [, , socketPath, tokenFile] = process.argv
const token = readFileSync(tokenFile, 'utf8').trim()
const MAX_REPLAY = 256 * 1024
const IDLE_EXIT_MS = 30_000

interface HostSession {
  proc: pty.IPty
  buffer: string
  exited?: number
}
const sessions = new Map<string, HostSession>()
const clients = new Set<Socket>()
const authed = new WeakSet<Socket>()

function broadcast(msg: object): void {
  const line = JSON.stringify(msg) + '\n'
  for (const c of clients) if (authed.has(c)) c.write(line)
}

let idleTimer: NodeJS.Timeout | null = null
function scheduleIdleExit(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = null
  const alive = [...sessions.values()].some((s) => s.exited === undefined)
  if (!alive && clients.size === 0) idleTimer = setTimeout(() => process.exit(0), IDLE_EXIT_MS)
}

function handle(sock: Socket, msg: Record<string, unknown>): void {
  if (!authed.has(sock)) {
    const given = Buffer.from(String(msg.token ?? ''))
    const want = Buffer.from(token)
    if (msg.t === 'hello' && given.length === want.length && timingSafeEqual(given, want)) {
      authed.add(sock)
      sock.write(JSON.stringify({ t: 'ready', pid: process.pid }) + '\n')
    } else sock.destroy()
    return
  }
  const id = String(msg.id ?? '')
  switch (msg.t) {
    case 'create': {
      if (sessions.has(id)) return
      const proc = pty.spawn(String(msg.file), (msg.args as string[]) ?? [], {
        name: 'xterm-256color',
        cols: Number(msg.cols) || 120,
        rows: Number(msg.rows) || 32,
        cwd: String(msg.cwd),
        env: msg.env as Record<string, string>
      })
      const s: HostSession = { proc, buffer: '' }
      sessions.set(id, s)
      proc.onData((data) => {
        s.buffer = (s.buffer + data).slice(-MAX_REPLAY)
        broadcast({ t: 'data', id, data })
      })
      proc.onExit(({ exitCode }) => {
        s.exited = exitCode
        broadcast({ t: 'exit', id, code: exitCode })
        sessions.delete(id)
        scheduleIdleExit()
      })
      return
    }
    case 'attach': {
      const s = sessions.get(id)
      sock.write(JSON.stringify(s ? { t: 'replay', id, data: s.buffer } : { t: 'exit', id, code: -1 }) + '\n')
      return
    }
    case 'write':
      sessions.get(id)?.proc.write(String(msg.data))
      return
    case 'resize': {
      const cols = Number(msg.cols)
      const rows = Number(msg.rows)
      if (cols > 0 && rows > 0) sessions.get(id)?.proc.resize(cols, rows)
      return
    }
    case 'kill': {
      const s = sessions.get(id)
      if (s) {
        try {
          s.proc.kill()
        } catch {
          /* already gone */
        }
      }
      return
    }
    case 'list':
      sock.write(JSON.stringify({ t: 'list', ids: [...sessions.keys()] }) + '\n')
      return
  }
}

if (process.platform !== 'win32' && existsSync(socketPath)) {
  try {
    unlinkSync(socketPath)
  } catch {
    /* ignore */
  }
}

const server = createServer((sock) => {
  clients.add(sock)
  scheduleIdleExit()
  let buf = ''
  sock.setEncoding('utf8')
  sock.on('data', (chunk: string) => {
    buf += chunk
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (!line) continue
      try {
        handle(sock, JSON.parse(line))
      } catch {
        /* ignore malformed */
      }
    }
  })
  const drop = (): void => {
    clients.delete(sock)
    scheduleIdleExit()
  }
  sock.on('close', drop)
  sock.on('error', drop)
})
server.listen(socketPath, () => {
  // Owner-only socket so other users on the machine cannot reach the agents' terminals.
  if (process.platform !== 'win32') {
    try {
      require('node:fs').chmodSync(socketPath, 0o600)
    } catch {
      /* best effort */
    }
  }
  scheduleIdleExit()
})
server.on('error', () => process.exit(1))
