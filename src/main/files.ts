import { watch, type FSWatcher } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileEntry } from '@shared/types'

const HIDDEN = new Set(['.git', '.DS_Store'])

export async function listDir(dir: string): Promise<FileEntry[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  return entries
    .filter((e) => !HIDDEN.has(e.name))
    .map((e) => ({ name: e.name, path: join(dir, e.name), isDir: e.isDirectory() }))
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
}

/** Watches folders (projects and worktrees) and reports changes, debounced per folder. */
export class FolderWatcher {
  private watchers = new Map<string, FSWatcher>()
  private timers = new Map<string, NodeJS.Timeout>()

  constructor(private onChange: (root: string) => void) {}

  watch(root: string): void {
    if (this.watchers.has(root)) return
    try {
      const w = watch(root, { recursive: true }, (_event, file) => {
        const f = String(file ?? '').replace(/\\/g, '/')
        // .git/index changes on stage/commit, which the changes panel cares about.
        if (f.startsWith('.git/') && f !== '.git/index' && f !== '.git/HEAD') return
        if (f.includes('node_modules/')) return
        clearTimeout(this.timers.get(root))
        this.timers.set(root, setTimeout(() => this.onChange(root), 300))
      })
      w.on('error', () => this.unwatch(root))
      this.watchers.set(root, w)
    } catch {
      // Recursive watching is not available everywhere; the panels still have refresh buttons.
    }
  }

  unwatch(root: string): void {
    this.watchers.get(root)?.close()
    this.watchers.delete(root)
    clearTimeout(this.timers.get(root))
  }

  unwatchUnder(prefix: string): void {
    for (const root of [...this.watchers.keys()]) if (root === prefix || root.startsWith(prefix)) this.unwatch(root)
  }

  closeAll(): void {
    for (const root of [...this.watchers.keys()]) this.unwatch(root)
  }
}
