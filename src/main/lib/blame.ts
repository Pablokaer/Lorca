import type { BlameLine } from '@shared/types'

/**
 * Parses `git blame --line-porcelain` output into one entry per line. Pure, unit-tested.
 * The porcelain format repeats a header block per line; author/summary carry over for
 * lines that share the same commit (git omits them on repeats).
 */
export function parseBlamePorcelain(out: string): BlameLine[] {
  const lines: BlameLine[] = []
  const commits = new Map<string, { author: string; time: number; summary: string }>()
  let cur: { commit: string; author: string; time: number; summary: string; line: number } | null = null
  for (const raw of out.split('\n')) {
    const header = raw.match(/^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$/)
    if (header) {
      const commit = header[1]
      const known = commits.get(commit)
      cur = { commit, line: Number(header[2]), author: known?.author ?? '', time: known?.time ?? 0, summary: known?.summary ?? '' }
      continue
    }
    if (!cur) continue
    if (raw.startsWith('author ')) cur.author = raw.slice(7)
    else if (raw.startsWith('author-time ')) cur.time = Number(raw.slice(12)) * 1000
    else if (raw.startsWith('summary ')) cur.summary = raw.slice(8)
    else if (raw.startsWith('\t')) {
      // The tab-prefixed line is the actual source line; the entry is complete.
      commits.set(cur.commit, { author: cur.author, time: cur.time, summary: cur.summary })
      lines.push({ line: cur.line, commit: cur.commit.slice(0, 8), author: cur.author, time: cur.time, summary: cur.summary })
      cur = null
    }
  }
  return lines
}
