import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Keeps each persistent session's recent terminal output on disk, so the scrollback
 * survives a full Lorca restart - and even a reboot that kills the agent. Orca does the
 * same: on next launch the terminal shows what it showed before, including output that
 * arrived while the app was closed.
 *
 * The buffer is a rolling tail, capped so the files never grow without bound.
 */

const CAP = 400_000
// Only trim once the buffer grows past this, so appends don't re-slice the whole string
// on every chunk (that would be O(n^2) for a session spewing megabytes).
const HIGH_WATER = CAP * 2
const FLUSH_MS = 1000

function dir(): string {
  const d = join(homedir(), '.pod', 'scrollback')
  if (!existsSync(d)) mkdirSync(d, { recursive: true, mode: 0o700 })
  return d
}

function fileFor(id: string): string {
  // Session ids are random UUIDs, but guard against anything odd reaching the path.
  const safe = id.replace(/[^\w-]/g, '')
  return join(dir(), `${safe}.log`)
}

const buffers = new Map<string, string>()
const dirty = new Set<string>()
let timer: NodeJS.Timeout | null = null

function schedule(): void {
  if (timer) return
  timer = setTimeout(flush, FLUSH_MS)
}

/** Appends output for a session. Trimmed to the last CAP chars lazily (see HIGH_WATER). */
export function append(id: string, data: string): void {
  if (!buffers.has(id)) buffers.set(id, read(id))
  let next = buffers.get(id)! + data
  if (next.length > HIGH_WATER) next = next.slice(-CAP)
  buffers.set(id, next)
  dirty.add(id)
  schedule()
}

/** Replaces a session's saved scrollback outright (used when tmux hands us its full history). */
export function seed(id: string, text: string): void {
  buffers.set(id, text.slice(-CAP))
  dirty.add(id)
  schedule()
}

/** The saved scrollback for a session (last CAP chars), or '' when there is none. */
export function read(id: string): string {
  if (buffers.has(id)) {
    const buf = buffers.get(id)!
    return buf.length > CAP ? buf.slice(-CAP) : buf
  }
  try {
    const f = fileFor(id)
    return existsSync(f) ? readFileSync(f, 'utf8') : ''
  } catch {
    return ''
  }
}

/** Drops a session's scrollback for good (session ended on purpose). */
export function clear(id: string): void {
  buffers.delete(id)
  dirty.delete(id)
  try {
    const f = fileFor(id)
    if (existsSync(f)) rmSync(f)
  } catch {
    /* already gone */
  }
}

/** Writes pending buffers to disk. Called on a timer and once more on shutdown. */
export function flush(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  for (const id of dirty) {
    try {
      const buf = buffers.get(id) ?? ''
      const capped = buf.length > CAP ? buf.slice(-CAP) : buf
      if (capped !== buf) buffers.set(id, capped) // keep memory bounded too
      writeFileSync(fileFor(id), capped, { mode: 0o600 })
    } catch {
      /* disk full or gone: keep the in-memory copy */
    }
  }
  dirty.clear()
}
