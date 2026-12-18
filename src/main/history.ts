import { createReadStream, existsSync, mkdirSync, appendFile, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { HistoryEntry, HistoryHit } from '@shared/types'
import { stripAnsi } from './lib/run'
import { extraStore } from './store'

const MAX_LOG_BYTES = 8 * 1024 * 1024

/** Keeps a plain-text copy of every session's output so past work can be searched. */
export class History {
  private pending = new Map<string, string>()
  private sizes = new Map<string, number>()
  private timer: NodeJS.Timeout

  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true })
    this.timer = setInterval(() => this.flush(), 1500)
  }

  file(id: string): string {
    return join(this.dir, `${id.replace(/[^0-9a-f-]/gi, '')}.log`)
  }

  start(e: HistoryEntry): void {
    extraStore.saveHistory(e)
  }

  update(id: string, patch: Partial<HistoryEntry>): void {
    const cur = extraStore.history().find((h) => h.id === id)
    if (cur) extraStore.saveHistory({ ...cur, ...patch })
  }

  append(id: string, data: string): void {
    if ((this.sizes.get(id) ?? 0) > MAX_LOG_BYTES) return
    this.pending.set(id, (this.pending.get(id) ?? '') + data)
  }

  flush(): void {
    for (const [id, raw] of this.pending) {
      const text = stripAnsi(raw).replace(/\r(?!\n)/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
      this.sizes.set(id, (this.sizes.get(id) ?? 0) + text.length)
      appendFile(this.file(id), text, () => undefined)
    }
    this.pending.clear()
  }

  list(): HistoryEntry[] {
    return [...extraStore.history()].sort((a, b) => b.startedAt - a.startedAt)
  }

  async read(id: string, maxLines = 3000): Promise<string> {
    this.flush()
    const f = this.file(id)
    if (!existsSync(f)) return ''
    const lines: string[] = []
    const rl = createInterface({ input: createReadStream(f, 'utf8'), crlfDelay: Infinity })
    for await (const line of rl) {
      if (!line.trim()) continue
      lines.push(line)
      if (lines.length > maxLines) lines.shift()
    }
    return lines.join('\n')
  }

  /** Case-insensitive search over all saved output, newest sessions first. */
  async search(query: string, limit = 200): Promise<HistoryHit[]> {
    this.flush()
    const q = query.trim().toLowerCase()
    if (q.length < 2) return []
    const hits: HistoryHit[] = []
    for (const e of this.list()) {
      const f = this.file(e.id)
      if (!existsSync(f)) continue
      let n = 0
      const rl = createInterface({ input: createReadStream(f, 'utf8'), crlfDelay: Infinity })
      for await (const line of rl) {
        n++
        if (line.toLowerCase().includes(q)) {
          hits.push({ sessionId: e.id, lineNo: n, text: line.trim().slice(0, 300) })
          if (hits.length >= limit) {
            rl.close()
            return hits
          }
        }
      }
    }
    return hits
  }

  remove(ids: string[]): void {
    for (const id of ids) rmSync(this.file(id), { force: true })
    extraStore.removeHistory(ids)
  }

  stop(): void {
    clearInterval(this.timer)
    this.flush()
  }
}
