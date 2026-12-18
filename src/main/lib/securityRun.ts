import type { SecurityAction, Shortcut } from '@shared/types'

export function reportPathFor(reportDir: string, now = new Date()): string {
  const stamp = now.toISOString().slice(0, 16).replace(/[:T]/g, '-')
  return `${reportDir.replace(/\/+$/, '')}/security-report-${stamp}.md`
}

/** Turns a security action's steps into shortcuts the chain runner can send, filling in tokens. */
export function buildSecuritySteps(action: SecurityAction, reportPath: string, target: string): Shortcut[] {
  const sub = (v?: string): string => (v ?? '').replace(/\{\{reportPath\}\}/g, reportPath).replace(/\{\{target\}\}/g, target)
  return action.steps.map((st, i) => ({
    id: `sec-${action.id}-${i}`,
    label: st.label,
    category: 'Security',
    kind: st.skill ? 'skill' : st.shell ? 'shell' : 'prompt',
    value: st.skill ? st.skill : st.shell ? sub(st.shell) : sub(st.prompt),
    ...(st.skill && st.prompt ? { presetArgs: sub(st.prompt) } : {})
  }))
}
