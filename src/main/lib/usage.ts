import type { PriceRate, Usage } from '@shared/types'

interface Entry {
  model?: string
  input: number
  output: number
  cacheWrite: number
  cacheRead: number
}

/**
 * Sums token usage from a Claude Code transcript (JSONL). Streaming writes the same
 * message id more than once, so the last entry per id wins.
 */
export function usageFromTranscript(jsonl: string, prices: Record<string, PriceRate>): Usage {
  const byId = new Map<string, Entry>()
  let anon = 0
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue
    let obj: { type?: string; message?: { id?: string; model?: string; usage?: Record<string, number> } }
    try {
      obj = JSON.parse(line)
    } catch {
      continue
    }
    const msg = obj.message
    if (obj.type !== 'assistant' || !msg?.usage) continue
    const u = msg.usage
    byId.set(msg.id ?? `anon-${anon++}`, {
      model: msg.model,
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0
    })
  }
  const usage: Usage = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, turns: byId.size }
  let cost = 0
  let priced = true
  for (const e of byId.values()) {
    usage.inputTokens += e.input
    usage.outputTokens += e.output
    usage.cacheWriteTokens += e.cacheWrite
    usage.cacheReadTokens += e.cacheRead
    if (e.model && e.model !== '<synthetic>') usage.model = e.model
    const rate = priceFor(e.model, prices)
    if (!rate) {
      if (e.input + e.output + e.cacheWrite + e.cacheRead > 0) priced = false
      continue
    }
    cost +=
      (e.input * rate.input + e.cacheWrite * rate.input * 1.25 + e.cacheRead * rate.input * 0.1 + e.output * rate.output) /
      1_000_000
  }
  if (priced && byId.size) usage.costUsd = Math.round(cost * 10000) / 10000
  return usage
}

export function priceFor(model: string | undefined, prices: Record<string, PriceRate>): PriceRate | undefined {
  if (!model) return undefined
  const id = model.toLowerCase()
  const key = Object.keys(prices)
    .sort((a, b) => b.length - a.length)
    .find((k) => id.includes(k.toLowerCase()))
  return key ? prices[key] : undefined
}

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    turns: a.turns + b.turns,
    costUsd: a.costUsd !== undefined && b.costUsd !== undefined ? a.costUsd + b.costUsd : (a.costUsd ?? b.costUsd),
    model: b.model ?? a.model
  }
}
