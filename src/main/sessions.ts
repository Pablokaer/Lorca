import { readFile } from 'node:fs/promises'
import type { SessionState, SessionStatus, Usage } from '@shared/types'
import { HOOK_STATES, type HookEvent } from './lib/hooks'
import { usageFromTranscript } from './lib/usage'
import type { HookPayload } from './hookServer'
import type { PtyManager } from './pty'
import { store } from './store'

type Listener = (s: SessionStatus) => void

/**
 * One place that knows what every session is doing. Agents with hooks report exact
 * states; the others are guessed from terminal output.
 */
export class SessionTracker {
  private status = new Map<string, SessionStatus>()
  private transcripts = new Map<string, string>()
  private usage = new Map<string, Usage>()
  private prompts = new Map<string, string>()
  private listeners = new Set<Listener>()
  private usageTimers = new Map<string, NodeJS.Timeout>()

  constructor(
    private ptys: PtyManager,
    private emit: (channel: string, ...args: unknown[]) => void
  ) {}

  onChange(l: Listener): () => void {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }

  get(id: string): SessionStatus | undefined {
    return this.status.get(id)
  }

  all(): SessionStatus[] {
    return [...this.status.values()]
  }

  set(id: string, state: SessionState, exact: boolean, message?: string): void {
    const prev = this.status.get(id)
    // A guess never overrides an exact state reported by hooks.
    if (!exact && prev?.exact && prev.state !== 'exited') return
    if (prev && prev.state === state && prev.message === message && prev.exact === exact) return
    const next: SessionStatus = { id, state, exact, message, at: Date.now() }
    this.status.set(id, next)
    this.emit('session:status', next)
    for (const l of this.listeners) l(next)
  }

  // ---- inputs ----
  hook(id: string, event: HookEvent, payload: HookPayload): void {
    if (!this.ptys.get(id)) return
    if (typeof payload.transcript_path === 'string') this.transcripts.set(id, payload.transcript_path)
    if (event === 'UserPromptSubmit' && typeof payload.prompt === 'string') this.prompts.set(id, payload.prompt)
    const state = HOOK_STATES[event]
    this.set(id, state, true, event === 'Notification' ? String(payload.message ?? 'Needs your input') : undefined)
    if (event === 'Stop' || event === 'Notification' || event === 'UserPromptSubmit') this.refreshUsageSoon(id)
  }

  busy(id: string): void {
    const info = this.ptys.get(id)
    if (info && !info.hooks) this.set(id, 'working', false)
  }

  quiet(id: string): void {
    const info = this.ptys.get(id)
    if (info && !info.hooks) this.set(id, 'done', false)
  }

  exited(id: string): void {
    this.set(id, 'exited', true)
    this.status.delete(id)
    this.transcripts.delete(id)
    this.usage.delete(id)
    clearTimeout(this.usageTimers.get(id))
    this.usageTimers.delete(id)
  }

  // ---- usage ----
  private refreshUsageSoon(id: string): void {
    clearTimeout(this.usageTimers.get(id))
    this.usageTimers.set(
      id,
      setTimeout(() => void this.refreshUsage(id), 500)
    )
  }

  async refreshUsage(id: string): Promise<Usage | undefined> {
    const file = this.transcripts.get(id)
    if (!file) return this.usage.get(id)
    try {
      const u = usageFromTranscript(await readFile(file, 'utf8'), store.settings().prices)
      this.usage.set(id, u)
      this.emit('session:usage', id, u)
      return u
    } catch {
      return this.usage.get(id)
    }
  }

  usageOf(id: string): Usage | undefined {
    return this.usage.get(id)
  }

  /** The last message the user (or Lorca) sent to this agent, from hooks. */
  promptOf(id: string): string | undefined {
    return this.prompts.get(id)
  }

  transcriptOf(id: string): string | undefined {
    return this.transcripts.get(id)
  }

  /** Text of the agent's last answer, from its transcript (agents with hooks only). */
  async lastAnswer(id: string): Promise<string | null> {
    const file = this.transcripts.get(id)
    if (!file) return null
    try {
      const lines = (await readFile(file, 'utf8')).trim().split('\n').reverse()
      for (const line of lines) {
        let obj: { type?: string; message?: { content?: unknown } }
        try {
          obj = JSON.parse(line)
        } catch {
          continue
        }
        if (obj.type !== 'assistant') continue
        const c = obj.message?.content
        const text = Array.isArray(c)
          ? c
              .filter((x: { type?: string }) => x?.type === 'text')
              .map((x: { text?: string }) => x.text ?? '')
              .join('\n')
          : typeof c === 'string'
            ? c
            : ''
        if (text.trim()) return text.trim()
      }
    } catch {
      /* transcript gone */
    }
    return null
  }

  /** Waits until the session reaches one of `states`, or rejects after `timeoutMs`. */
  waitFor(id: string, states: SessionState[], timeoutMs: number, signal?: AbortSignal): Promise<SessionStatus> {
    return new Promise((resolve, reject) => {
      const cur = this.status.get(id)
      if (cur && states.includes(cur.state)) return resolve(cur)
      const done = (fn: () => void): void => {
        clearTimeout(timer)
        off()
        signal?.removeEventListener('abort', onAbort)
        fn()
      }
      const off = this.onChange((s) => {
        if (s.id !== id) return
        if (s.state === 'exited') done(() => reject(new Error('The terminal closed.')))
        else if (states.includes(s.state)) done(() => resolve(s))
      })
      const timer = setTimeout(() => done(() => reject(new Error('Timed out waiting for the agent.'))), timeoutMs)
      const onAbort = (): void => done(() => reject(new Error('Cancelled.')))
      signal?.addEventListener('abort', onAbort)
    })
  }
}
