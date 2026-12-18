import type { AgentRun } from '@shared/types'

/**
 * Renders a finished agent run as a Markdown report: summary, changed files with line
 * counts, and the tool-call timeline. Pure (no fs), so it is unit-tested.
 */
export function buildRunReport(run: AgentRun, opts: { project?: string } = {}): string {
  const lines: string[] = []
  const when = new Date(run.startedAt).toISOString().replace('T', ' ').slice(0, 16)
  lines.push(`# Run report — ${run.sessionTitle}`)
  lines.push('')
  if (opts.project) lines.push(`- **Project:** ${opts.project}`)
  lines.push(`- **Started:** ${when} UTC`)
  if (run.outcome) lines.push(`- **Outcome:** ${run.outcome}`)
  lines.push(`- **Folder:** ${run.cwd}`)
  lines.push('')

  if (run.prompt) {
    lines.push('## Prompt')
    lines.push('')
    lines.push(fence(run.prompt))
    lines.push('')
  }

  lines.push('## Files changed')
  lines.push('')
  if (run.files.length) {
    const added = run.files.reduce((n, f) => n + (f.added ?? 0), 0)
    const removed = run.files.reduce((n, f) => n + (f.removed ?? 0), 0)
    lines.push(`${run.files.length} file(s), +${added} / -${removed}`)
    lines.push('')
    for (const f of run.files) lines.push(`- \`${f.status}\` ${f.path} (+${f.added ?? 0}/-${f.removed ?? 0})`)
  } else {
    lines.push('_No file changes recorded._')
  }
  lines.push('')

  if (run.events?.length) {
    lines.push('## Timeline')
    lines.push('')
    for (const e of run.events) {
      const at = new Date(e.at).toISOString().slice(11, 19)
      lines.push(`- ${at} **${e.tool}**${e.detail ? ` — ${e.detail}` : ''}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

function fence(text: string): string {
  const body = text.replace(/```/g, '`\u200b``').trim()
  return '```\n' + body + '\n```'
}
