export type DiffLineKind = 'add' | 'del' | 'ctx' | 'hunk' | 'meta'
export interface DiffLine {
  kind: DiffLineKind
  text: string
  oldNo?: number
  newNo?: number
}

/** Splits a unified diff into typed lines with line numbers. */
export function parseUnifiedDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = []
  let oldNo = 0
  let newNo = 0
  let inHunk = false
  for (const raw of diff.replace(/\r\n/g, '\n').split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) {
      oldNo = Number(hunk[1])
      newNo = Number(hunk[2])
      inHunk = true
      out.push({ kind: 'hunk', text: raw })
    } else if (!inHunk || raw.startsWith('diff --git')) {
      inHunk = false
      if (raw) out.push({ kind: 'meta', text: raw })
    } else if (raw.startsWith('+')) {
      out.push({ kind: 'add', text: raw.slice(1), newNo: newNo++ })
    } else if (raw.startsWith('-')) {
      out.push({ kind: 'del', text: raw.slice(1), oldNo: oldNo++ })
    } else if (raw.startsWith('\\')) {
      out.push({ kind: 'meta', text: raw })
    } else if (raw.startsWith(' ')) {
      out.push({ kind: 'ctx', text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ })
    }
  }
  return out
}

export interface SplitRow {
  kind: 'hunk' | 'ctx' | 'change'
  left?: DiffLine
  right?: DiffLine
  text?: string
}

/** Pairs removed and added lines so the old and new code sit side by side. */
export function sideBySide(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let dels: DiffLine[] = []
  let adds: DiffLine[] = []
  const flush = (): void => {
    const n = Math.max(dels.length, adds.length)
    for (let i = 0; i < n; i++) rows.push({ kind: 'change', left: dels[i], right: adds[i] })
    dels = []
    adds = []
  }
  for (const l of lines) {
    if (l.kind === 'del') dels.push(l)
    else if (l.kind === 'add') adds.push(l)
    else {
      flush()
      if (l.kind === 'hunk') rows.push({ kind: 'hunk', text: l.text })
      else if (l.kind === 'ctx') rows.push({ kind: 'ctx', left: l, right: l })
    }
  }
  flush()
  return rows
}

