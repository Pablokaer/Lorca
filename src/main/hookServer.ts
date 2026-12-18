import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isHookEvent, type HookEvent } from './lib/hooks'

export interface HookPayload {
  session_id?: string
  transcript_path?: string
  message?: string
  [key: string]: unknown
}

/**
 * Local endpoint for Claude Code hooks. Listens on 127.0.0.1 only and checks a random
 * token, written with owner-only permissions to ~/.pod/hook-token.
 */
export class HookServer {
  private server: Server | null = null
  private token = randomBytes(24).toString('hex')
  port = 0

  /** The response waits for `onHook`, so a hook can hold the agent briefly (e.g. while Lorca snapshots the code). */
  constructor(private onHook: (sessionId: string, event: HookEvent, payload: HookPayload) => void | Promise<void>) {}

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const m = /^\/hook\/([0-9a-f-]{36})\/([A-Za-z]+)$/.exec(req.url ?? '')
      if (req.method !== 'POST' || !m || !isHookEvent(m[2])) {
        res.writeHead(404).end()
        return
      }
      const given = Buffer.from(String(req.headers['x-pod-token'] ?? ''))
      const want = Buffer.from(this.token)
      if (given.length !== want.length || !timingSafeEqual(given, want)) {
        res.writeHead(403).end()
        return
      }
      let body = ''
      let tooBig = false
      req.on('data', (c: Buffer) => {
        if (body.length > 1_000_000) tooBig = true
        else body += c.toString('utf8')
      })
      req.on('end', () => {
        if (tooBig) return res.writeHead(413).end()
        let payload: HookPayload = {}
        try {
          payload = body ? JSON.parse(body) : {}
        } catch {
          /* hooks may send nothing useful; the event itself is what matters */
        }
        Promise.resolve()
          .then(() => this.onHook(m[1], m[2] as HookEvent, payload))
          .catch(() => undefined)
          .finally(() => res.writeHead(204).end())
      })
    })
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
    const addr = this.server.address()
    this.port = typeof addr === 'object' && addr ? addr.port : 0
    const dir = join(homedir(), '.pod')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'hook-token'), this.token, { mode: 0o600 })
    writeFileSync(join(dir, 'hook-port'), String(this.port), { mode: 0o600 })
  }

  stop(): void {
    this.server?.close()
  }
}
