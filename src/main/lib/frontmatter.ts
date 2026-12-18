/**
 * Minimal YAML frontmatter reader for SKILL.md / command files.
 * Only reads top-level `key: value` scalars, which is all skills need.
 */
export function parseFrontmatter(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  const normalized = text.replace(/^﻿/, '').replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return out
  const end = normalized.indexOf('\n---', 4)
  if (end === -1) return out
  const block = normalized.slice(4, end)
  for (const line of block.split('\n')) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (!m) continue
    let value = m[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      const quote = value[0]
      value = value.slice(1, -1)
      if (quote === '"') value = value.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    }
    out[m[1]] = value
  }
  return out
}
