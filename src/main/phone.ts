import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { networkInterfaces } from 'node:os'
import type { PhoneDevice, SessionInfo, SessionStatus, Shortcut, Usage } from '@shared/types'
import { PHONE_PAGE } from './phonePage'

export interface PhoneDeps {
  projects(): { id: string; name: string }[]
  sessions(): SessionInfo[]
  status(id: string): SessionStatus | undefined
  usage(id: string): Usage | undefined
  lines(id: string, n: number): string[]
  shortcuts(sessionId: string): Shortcut[]
  send(sessionId: string, text: string): void
  write(sessionId: string, data: string): void
  runShortcut(sessionId: string, shortcutId: string, args: string): Promise<string>
  token(): string
  readOnly(): boolean
  requireApproval(): boolean
  /** Returns the device's approval state, recording a pending one and notifying the desktop. */
  deviceState(id: string, name: string, ip: string): 'approved' | 'pending' | 'denied'
}

/** LAN addresses a phone on the same Wi-Fi can reach. */
export function lanAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address)
  }
  return out
}

export function newPhoneToken(): string {
  return randomBytes(24).toString('base64url')
}

const MAX_FAILS = 10
const LOCK_MS = 60_000

/**
 * Small web server for the phone companion. Off unless enabled in Settings. Every API call
 * needs the pairing token (in the QR code's URL fragment); a new device must be approved on
 * the desktop; repeated bad tokens from one address are locked out; and it can serve over
 * HTTPS with a self-signed certificate.
 */
export class PhoneServer {
  private server: Server | null = null
  private streams = new Set<ServerResponse>()
  private fails = new Map<string, { n: number; until: number }>()
  port = 0
  https = false

  constructor(private deps: PhoneDeps) {}

  get running(): boolean {
    return !!this.server
  }

  async start(port: number, tls?: { key: string; cert: string }): Promise<void> {
    this.stop()
    const handler = (req: IncomingMessage, res: ServerResponse): void => {
      this.route(req, res).catch((e) => json(res, 500, { error: String(e?.message ?? e) }))
    }
    const server = tls ? createHttpsServer({ key: tls.key, cert: tls.cert }, handler) : createHttpServer(handler)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '0.0.0.0', () => resolve())
    })
    this.server = server
    this.port = port
    this.https = !!tls
  }

  stop(): void {
    for (const s of this.streams) s.end()
    this.streams.clear()
    this.server?.close()
    this.server = null
  }

  /** Pushes a change to every open phone page. */
  broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const s of this.streams) s.write(payload)
  }

  private clientIp(req: IncomingMessage): string {
    return req.socket.remoteAddress ?? 'unknown'
  }

  private lockedOut(ip: string): boolean {
    const f = this.fails.get(ip)
    return !!f && f.n >= MAX_FAILS && Date.now() < f.until
  }

  private noteFail(ip: string): void {
    const f = this.fails.get(ip) ?? { n: 0, until: 0 }
    f.n += 1
    f.until = Date.now() + LOCK_MS
    this.fails.set(ip, f)
  }

  private authed(req: IncomingMessage, url: URL): boolean {
    const given = Buffer.from(String(req.headers['x-pod-token'] ?? url.searchParams.get('t') ?? ''))
    const want = Buffer.from(this.deps.token())
    const ok = given.length === want.length && want.length > 0 && timingSafeEqual(given, want)
    const ip = this.clientIp(req)
    if (ok) this.fails.delete(ip)
    else this.noteFail(ip)
    return ok
  }

  private deviceId(req: IncomingMessage, url: URL): string {
    return String(req.headers['x-pod-device'] ?? url.searchParams.get('d') ?? '').slice(0, 64)
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://phone')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'"
      })
      res.end(PHONE_PAGE)
      return
    }
    if (!url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found' })

    const ip = this.clientIp(req)
    if (this.lockedOut(ip)) return json(res, 429, { error: 'Too many bad attempts. Wait a minute and scan the QR code again.' })
    if (!this.authed(req, url)) return json(res, 401, { error: 'Pairing token missing or wrong. Scan the QR code in Lorca again.' })

    // Device approval: a known token on a new device still needs a yes on the desktop.
    const deviceId = this.deviceId(req, url)
    if (this.deps.requireApproval()) {
      if (!deviceId) return json(res, 400, { error: 'This browser did not send a device id. Reload the page.' })
      const name = String(req.headers['x-pod-device-name'] ?? 'Phone').slice(0, 40)
      const state = this.deps.deviceState(deviceId, name, ip)
      if (state === 'denied') return json(res, 403, { error: 'This device was blocked in Lorca.' })
      if (state === 'pending') return json(res, 403, { error: 'pending', pending: true })
    }

    const readOnly = this.deps.readOnly()

    if (req.method === 'GET' && url.pathname === '/api/state') {
      const projects = this.deps.projects()
      const sessions = this.deps.sessions().map((s) => ({
        id: s.id,
        projectId: s.projectId,
        title: s.title,
        kind: s.kind,
        branch: s.worktree?.branch,
        status: this.deps.status(s.id),
        usage: this.deps.usage(s.id),
        lines: this.deps.lines(s.id, 30)
      }))
      return json(res, 200, { projects, sessions, readOnly })
    }
    if (req.method === 'GET' && url.pathname === '/api/shortcuts') {
      if (readOnly) return json(res, 200, [])
      return json(res, 200, this.deps.shortcuts(url.searchParams.get('session') ?? ''))
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
      res.write(': connected\n\n')
      this.streams.add(res)
      const ping = setInterval(() => res.write(': ping\n\n'), 20000)
      req.on('close', () => {
        clearInterval(ping)
        this.streams.delete(res)
      })
      return
    }
    if (req.method === 'POST') {
      if (readOnly) return json(res, 403, { error: 'Lorca is in read-only mode for phones. You can watch, but not type or run anything.' })
      const body = await readJson(req)
      const sessionId = String(body.sessionId ?? '')
      if (!this.deps.sessions().some((s) => s.id === sessionId)) return json(res, 404, { error: 'That terminal is gone.' })
      if (url.pathname === '/api/send') {
        const keys: Record<string, string> = { enter: '\r', esc: '\x1b', up: '\x1b[A', down: '\x1b[B', tab: '\t' }
        if (typeof body.key === 'string') {
          const data = keys[body.key]
          if (!data) return json(res, 400, { error: 'Unknown key.' })
          this.deps.write(sessionId, data)
          return json(res, 200, { ok: true })
        }
        const text = String(body.text ?? '').replace(/[\r\n]+/g, ' ').slice(0, 4000)
        if (!text.trim()) return json(res, 400, { error: 'Empty message.' })
        this.deps.send(sessionId, text)
        return json(res, 200, { ok: true })
      }
      if (url.pathname === '/api/shortcut') {
        const line = await this.deps.runShortcut(sessionId, String(body.shortcutId ?? ''), String(body.args ?? ''))
        return json(res, 200, { ok: true, line })
      }
    }
    json(res, 404, { error: 'Not found' })
  }
}

/** A self-signed certificate for the phone server, generated once and reused. */
export function makeSelfSigned(hosts: string[]): { key: string; cert: string } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const selfsigned = require('selfsigned') as typeof import('selfsigned')
  const altNames = [
    { type: 2, value: 'localhost' },
    ...hosts.filter((h) => /^\d+\.\d+\.\d+\.\d+$/.test(h)).map((ip) => ({ type: 7, ip }))
  ]
  const pems = selfsigned.generate([{ name: 'commonName', value: 'Lorca phone companion' }], {
    days: 3650,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames }]
  })
  return { key: pems.private, cert: pems.cert }
}

export function describeDevice(d: PhoneDevice): string {
  return `${d.name} (${d.ip})`
}

function json(res: ServerResponse, code: number, data: unknown): void {
  if (res.headersSent) return
  res.writeHead(code, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(data))
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (c: Buffer) => {
      body += c.toString('utf8')
      if (body.length > 100_000) {
        reject(new Error('Too large'))
        req.destroy()
      }
    })
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {})
      } catch {
        reject(new Error('Bad JSON'))
      }
    })
  })
}
