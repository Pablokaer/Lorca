import type { ChangedFile, RepoStatus } from '@shared/types'

/** Parses `git status --porcelain=v1 -z --branch`. */
export function parseStatus(out: string): Omit<RepoStatus, 'isRepo'> {
  const parts = out.split('\0')
  let branch = ''
  let upstream: string | undefined
  let ahead = 0
  let behind = 0
  const files: ChangedFile[] = []

  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (!entry) continue
    if (entry.startsWith('## ')) {
      const head = entry.slice(3)
      // "No commits yet on main", "HEAD (no branch)", "main...origin/main [ahead 1, behind 2]"
      const noCommits = /^No commits yet on (.+)$/.exec(head) ?? /^Initial commit on (.+)$/.exec(head)
      if (noCommits) {
        branch = noCommits[1]
        continue
      }
      const m = /^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(head)
      if (m) {
        branch = m[1]
        upstream = m[2]
        const a = /ahead (\d+)/.exec(m[3] ?? '')
        const b = /behind (\d+)/.exec(m[3] ?? '')
        ahead = a ? Number(a[1]) : 0
        behind = b ? Number(b[1]) : 0
      }
      continue
    }
    const status = entry.slice(0, 2)
    const path = entry.slice(3)
    const file: ChangedFile = {
      path,
      status,
      untracked: status === '??',
      staged: status !== '??' && status[0] !== ' ',
      unstaged: status === '??' || status[1] !== ' '
    }
    // Renames and copies carry the original path in the next NUL-separated field.
    if (status[0] === 'R' || status[0] === 'C') file.from = parts[++i]
    files.push(file)
  }
  return { branch, upstream, ahead, behind, files }
}

export interface WorktreeEntry {
  path: string
  branch?: string
  head?: string
  bare: boolean
  detached: boolean
}

/** Parses `git worktree list --porcelain`. */
export function parseWorktreeList(out: string): WorktreeEntry[] {
  const list: WorktreeEntry[] = []
  for (const block of out.replace(/\r\n/g, '\n').split('\n\n')) {
    const lines = block.split('\n').filter(Boolean)
    if (!lines.length) continue
    const e: WorktreeEntry = { path: '', bare: false, detached: false }
    for (const line of lines) {
      if (line.startsWith('worktree ')) e.path = line.slice(9)
      else if (line.startsWith('HEAD ')) e.head = line.slice(5)
      else if (line.startsWith('branch ')) e.branch = line.slice(7).replace(/^refs\/heads\//, '')
      else if (line === 'bare') e.bare = true
      else if (line === 'detached') e.detached = true
    }
    if (e.path) list.push(e)
  }
  return list
}

/** Turns free text into a safe git branch segment. */
export function slugify(text: string, max = 40): string {
  const slug = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '')
  return slug || 'work'
}
