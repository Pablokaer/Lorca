import { execFile } from 'node:child_process'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import type { SearchHit } from '@shared/types'

const exec = promisify(execFile)

export interface SearchOptions {
  regex?: boolean
  caseSensitive?: boolean
  /** Max files to return. */
  limit?: number
}

export type { SearchHit }

const SKIP = new Set(['.git', 'node_modules', 'dist', 'out', 'build', '.next', '.cache', 'coverage', '.pod'])
const MAX_FILE = 2 * 1024 * 1024

/**
 * Finds matching lines under `root`. Uses `git grep` when the folder is a git repo (fast,
 * respects .gitignore) and otherwise walks the tree. Returns at most `limit` hits.
 */
export async function search(root: string, query: string, opts: SearchOptions = {}): Promise<SearchHit[]> {
  if (!query) return []
  const limit = opts.limit ?? 1000
  const viaGit = await gitGrep(root, query, opts, limit)
  if (viaGit) return viaGit
  return walkGrep(root, query, opts, limit)
}

async function gitGrep(root: string, query: string, opts: SearchOptions, limit: number): Promise<SearchHit[] | null> {
  const args = ['grep', '-n', '--no-color', '-I', '--untracked']
  if (!opts.caseSensitive) args.push('-i')
  if (opts.regex) args.push('-E')
  else args.push('-F')
  args.push('-e', query)
  try {
    const { stdout } = await exec('git', args, { cwd: root, maxBuffer: 16 * 1024 * 1024 })
    return parseGrep(stdout, limit)
  } catch (e) {
    const err = e as { code?: number; stderr?: string }
    // git grep exits 1 with no matches (not an error), but non-repo folders print to stderr.
    if (err.code === 1 && !err.stderr) return []
    return null
  }
}

function parseGrep(stdout: string, limit: number): SearchHit[] {
  const hits: SearchHit[] = []
  for (const raw of stdout.split('\n')) {
    if (!raw || hits.length >= limit) break
    const m = raw.match(/^(.*?):(\d+):(.*)$/)
    if (!m) continue
    hits.push({ file: m[1], line: Number(m[2]), text: m[3].slice(0, 400) })
  }
  return hits
}

function matcher(query: string, opts: SearchOptions): (line: string) => boolean {
  if (opts.regex) {
    const re = new RegExp(query, opts.caseSensitive ? '' : 'i')
    return (line) => re.test(line)
  }
  const needle = opts.caseSensitive ? query : query.toLowerCase()
  return (line) => (opts.caseSensitive ? line : line.toLowerCase()).includes(needle)
}

async function walkGrep(root: string, query: string, opts: SearchOptions, limit: number): Promise<SearchHit[]> {
  const test = matcher(query, opts)
  const hits: SearchHit[] = []
  async function walk(dir: string): Promise<void> {
    if (hits.length >= limit) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (hits.length >= limit) return
      if (e.name.startsWith('.') && SKIP.has(e.name)) continue
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (SKIP.has(e.name)) continue
        await walk(full)
      } else if (e.isFile()) {
        try {
          const s = await stat(full)
          if (s.size > MAX_FILE) continue
          const text = await readFile(full, 'utf8')
          if (text.includes('\u0000')) continue
          const lines = text.split('\n')
          for (let i = 0; i < lines.length && hits.length < limit; i++) {
            if (test(lines[i])) hits.push({ file: relative(root, full), line: i + 1, text: lines[i].slice(0, 400) })
          }
        } catch {
          /* unreadable/binary */
        }
      }
    }
  }
  await walk(root)
  return hits
}

export interface ReplaceResult {
  files: number
  replacements: number
}

/**
 * Replaces every occurrence of `query` with `replacement` across the given files
 * (relative to root). Plain text by default; set regex for pattern replacement.
 */
export async function replaceInFiles(root: string, query: string, replacement: string, files: string[], opts: SearchOptions = {}): Promise<ReplaceResult> {
  if (!query) return { files: 0, replacements: 0 }
  const re = opts.regex
    ? new RegExp(query, opts.caseSensitive ? 'g' : 'gi')
    : new RegExp(escapeRegExp(query), opts.caseSensitive ? 'g' : 'gi')
  let changed = 0
  let count = 0
  for (const rel of files) {
    const full = join(root, rel)
    try {
      const text = await readFile(full, 'utf8')
      const matches = text.match(re)
      if (!matches) continue
      await writeFile(full, text.replace(re, replacement))
      changed++
      count += matches.length
    } catch {
      /* skip unreadable files */
    }
  }
  return { files: changed, replacements: count }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
