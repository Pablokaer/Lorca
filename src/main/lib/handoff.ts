import type { ContextPin } from '@shared/types'

export interface HandoffFile {
  path: string
  status: string
  added?: number
  removed?: number
}

export interface HandoffInput {
  /** Title of the agent handing off. */
  from: string
  /** Files it changed. */
  files: HandoffFile[]
  /** The agent's last answer/summary, if any. */
  summary?: string
  /** An extra instruction from the user. */
  note?: string
}

/**
 * Builds the prompt given to the next agent in a handoff, so it starts with the previous
 * agent's changes and summary instead of a blank slate. Pure, so it is unit-tested.
 */
export function buildHandoffPrompt(input: HandoffInput): string {
  const parts: string[] = []
  parts.push(`You are picking up work from "${input.from}".`)
  if (input.files.length) {
    const list = input.files
      .slice(0, 40)
      .map((f) => `${f.status} ${f.path}${f.added != null ? ` (+${f.added}/-${f.removed ?? 0})` : ''}`)
      .join('; ')
    parts.push(`Files it changed: ${list}.`)
  } else {
    parts.push('It made no committed file changes yet.')
  }
  if (input.summary) parts.push(`Its summary: ${input.summary.replace(/\s+/g, ' ').trim().slice(0, 4000)}`)
  parts.push(input.note?.trim() ? `Your task: ${input.note.trim()}` : 'Continue the work: review what was done, then carry it forward.')
  return parts.join(' ')
}

/** Formats pinned context into a block an agent can read. */
export function formatPins(pins: ContextPin[]): string {
  if (!pins.length) return ''
  const body = pins.map((p) => `### ${p.label}\n${p.text.trim()}`).join('\n\n')
  return `Project context to keep in mind:\n\n${body}`
}
