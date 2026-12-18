import type { ChainProgress, SessionInfo, Shortcut } from '@shared/types'
import type { SessionTracker } from './sessions'

export interface ChainDeps {
  tracker: SessionTracker
  session(id: string): SessionInfo | undefined
  /** Sends one non-chain shortcut; returns the line typed. */
  send(sessionId: string, shortcut: Shortcut, args: string): string
  emit(p: ChainProgress): void
}

const START_TIMEOUT = 60_000
const STEP_TIMEOUT = 3 * 60 * 60 * 1000

/** Runs shortcuts one after another in one session, waiting for the agent to finish each. */
export class ChainRunner {
  private running = new Map<string, AbortController>()

  constructor(private deps: ChainDeps) {}

  isRunning(sessionId: string): boolean {
    return this.running.has(sessionId)
  }

  cancel(sessionId: string): void {
    this.running.get(sessionId)?.abort()
  }

  async run(sessionId: string, chain: Shortcut, steps: Shortcut[], args: string): Promise<void> {
    if (this.running.has(sessionId)) throw new Error('A routine is already running in this terminal.')
    if (!steps.length) throw new Error('This routine has no steps.')
    const ac = new AbortController()
    this.running.set(sessionId, ac)
    const base = { sessionId, chainId: chain.id, label: chain.label, total: steps.length }
    try {
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]
        this.deps.emit({ ...base, step: i + 1, stepLabel: step.label, state: 'running' })
        const { tracker } = this.deps
        const before = tracker.get(sessionId)?.at ?? 0
        // Only the first step gets the user's arguments.
        this.deps.send(sessionId, step, i === 0 ? args : '')
        // Wait for the agent to start on this step, then to finish it.
        await waitAfter(tracker, sessionId, before, ['working'], START_TIMEOUT, ac.signal).catch((e) => {
          // A step can finish so fast that "working" was never seen; accept a fresh "done".
          const cur = tracker.get(sessionId)
          if (cur && cur.at > before && cur.state === 'done') return cur
          throw e
        })
        const cur = tracker.get(sessionId)
        if (!(cur && cur.state === 'done' && cur.at > before)) {
          await tracker.waitFor(sessionId, ['done', 'idle'], STEP_TIMEOUT, ac.signal)
        }
      }
      this.deps.emit({ ...base, step: steps.length, stepLabel: steps[steps.length - 1].label, state: 'done' })
    } catch (e) {
      const cancelled = ac.signal.aborted
      this.deps.emit({
        ...base,
        step: 0,
        stepLabel: '',
        state: cancelled ? 'cancelled' : 'failed',
        error: cancelled ? undefined : (e as Error).message
      })
    } finally {
      this.running.delete(sessionId)
    }
  }
}

function waitAfter(
  tracker: SessionTracker,
  id: string,
  after: number,
  states: Parameters<SessionTracker['waitFor']>[1],
  timeout: number,
  signal: AbortSignal
): Promise<unknown> {
  const cur = tracker.get(id)
  if (cur && cur.at > after && states.includes(cur.state)) return Promise.resolve(cur)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(() => reject(new Error('The agent did not start the step.'))), timeout)
    const off = tracker.onChange((s) => {
      if (s.id !== id) return
      if (s.state === 'exited') finish(() => reject(new Error('The terminal closed.')))
      else if (states.includes(s.state)) finish(() => resolve(s))
    })
    const onAbort = (): void => finish(() => reject(new Error('Cancelled.')))
    signal.addEventListener('abort', onAbort)
    function finish(fn: () => void): void {
      clearTimeout(timer)
      off()
      signal.removeEventListener('abort', onAbort)
      fn()
    }
  })
}
