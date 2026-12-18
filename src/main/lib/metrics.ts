import type { AgentRun, Metrics } from '@shared/types'

export interface MetricLookups {
  /** Estimated cost for a run's session, USD. */
  cost?: (sessionId: string) => number
  /** Agent kind for a run's session. */
  agent?: (sessionId: string) => string
  /** Input/output tokens for a run's session. */
  tokens?: (sessionId: string) => { input: number; output: number }
}

/**
 * Aggregates finished agent runs into dashboard totals: counts, outcomes, cost, tokens,
 * and breakdowns by day and by agent. Cost/tokens/agent come from lookups (runs do not
 * carry them). Pure (no fs, no Electron) so it is unit-tested.
 */
export function computeMetrics(runs: AgentRun[], look: MetricLookups = {}): Metrics {
  const m: Metrics = { runs: 0, committed: 0, reverted: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, byDay: [], byAgent: [] }
  const days = new Map<string, { runs: number; costUsd: number }>()
  const agents = new Map<string, { runs: number; costUsd: number }>()
  for (const r of runs) {
    m.runs++
    if (r.outcome === 'committed') m.committed++
    if (r.outcome === 'reverted') m.reverted++
    const cost = look.cost?.(r.sessionId) ?? 0
    const tok = look.tokens?.(r.sessionId) ?? { input: 0, output: 0 }
    m.costUsd += cost
    m.inputTokens += tok.input
    m.outputTokens += tok.output
    const day = new Date(r.startedAt).toISOString().slice(0, 10)
    const d = days.get(day) ?? { runs: 0, costUsd: 0 }
    d.runs++
    d.costUsd += cost
    days.set(day, d)
    const key = look.agent?.(r.sessionId) || 'agent'
    const a = agents.get(key) ?? { runs: 0, costUsd: 0 }
    a.runs++
    a.costUsd += cost
    agents.set(key, a)
  }
  m.costUsd = round(m.costUsd)
  m.byDay = [...days.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, v]) => ({ day, runs: v.runs, costUsd: round(v.costUsd) }))
  m.byAgent = [...agents.entries()].sort((a, b) => b[1].runs - a[1].runs).map(([agent, v]) => ({ agent, runs: v.runs, costUsd: round(v.costUsd) }))
  return m
}

function round(n: number): number {
  return Math.round(n * 100) / 100
}
