import { randomUUID } from 'node:crypto'
import { copyFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { AgentRun, RunEvent, SessionInfo } from '@shared/types'
import * as G from './git'
import { parseNumstat } from './lib/remote'
import { isInside } from './lib/paths'
import { log } from './log'
import { extraStore } from './store'

/**
 * Snapshot of a folder's files as a git tree, without touching the real index or making a
 * commit: a copy of the index takes every change (including new, not-ignored files) and is
 * written as a tree. Untracked ignored files (node_modules, build output) are left out.
 */
export async function snapshotTree(cwd: string): Promise<string> {
  const indexPath = (await G.git(cwd, ['rev-parse', '--git-path', 'index'])).trim()
  const real = isAbsolute(indexPath) ? indexPath : resolve(cwd, indexPath)
  const tmp = join(tmpdir(), `pod-index-${randomUUID()}`)
  try {
    if (existsSync(real)) await copyFile(real, tmp)
    const env = { GIT_INDEX_FILE: tmp }
    await G.git(cwd, ['add', '-A', '--', '.'], [0], env)
    return (await G.git(cwd, ['write-tree'], [0], env)).trim()
  } finally {
    await rm(tmp, { force: true })
  }
}

/** Keeps snapshot trees from being garbage-collected. */
async function keep(cwd: string, runId: string, which: 'before' | 'after', tree: string): Promise<void> {
  await G.git(cwd, ['update-ref', `refs/pod/runs/${runId}/${which}`, tree]).catch((e) => log.warn('update-ref', e))
}

export async function runFiles(cwd: string, before: string, after: string): Promise<AgentRun['files']> {
  const numstat = parseNumstat(await G.git(cwd, ['diff', '--numstat', '-M', before, after]))
  const statusOf = new Map<string, string>()
  for (const line of (await G.git(cwd, ['diff', '--name-status', '-M', before, after])).split('\n').filter(Boolean)) {
    const parts = line.split('\t')
    statusOf.set(parts[parts.length - 1], parts[0][0])
  }
  return numstat.map((f) => ({ ...f, status: statusOf.get(f.path) ?? 'M' }))
}

/** Records every agent run (prompt → finished) as a before/after pair of snapshots. */
export class RunRecorder {
  private open = new Map<string, Promise<AgentRun | null>>()
  /** Tool-call events buffered per session while a run is in progress. */
  private events = new Map<string, RunEvent[]>()

  /** Records a tool call an agent made (from hooks), for the run timeline. */
  addEvent(sessionId: string, ev: RunEvent): void {
    const list = this.events.get(sessionId) ?? []
    if (list.length < 1000) list.push(ev)
    this.events.set(sessionId, list)
  }

  constructor(
    private emit: (run: AgentRun | null, removedId?: string) => void,
    private promptOf: (sessionId: string) => string | undefined
  ) {}

  list(projectId?: string): AgentRun[] {
    return extraStore
      .runs()
      .filter((r) => !projectId || r.projectId === projectId)
      .sort((a, b) => b.startedAt - a.startedAt)
  }

  get(id: string): AgentRun | undefined {
    return extraStore.runs().find((r) => r.id === id)
  }

  lastFinished(sessionId: string): AgentRun | undefined {
    return this.list().find((r) => r.sessionId === sessionId && r.after)
  }

  isOpen(sessionId: string): boolean {
    return this.open.has(sessionId)
  }

  /** Resolves once the "before" snapshot of the open run exists. */
  async ready(sessionId: string): Promise<void> {
    await this.open.get(sessionId)
  }

  /** The agent started working: snapshot the folder as it was. */
  start(info: SessionInfo): void {
    if (this.open.has(info.id)) return
    const p = (async (): Promise<AgentRun | null> => {
      if (!(await G.isRepo(info.cwd))) return null
      const run: AgentRun = {
        id: randomUUID(),
        sessionId: info.id,
        projectId: info.projectId,
        sessionTitle: info.title,
        cwd: info.cwd,
        before: await snapshotTree(info.cwd),
        startedAt: Date.now(),
        files: [],
        reviewed: false
      }
      await keep(info.cwd, run.id, 'before', run.before)
      this.events.set(info.id, [])
      return run
    })().catch((e) => {
      log.warn('run snapshot failed', e)
      return null
    })
    this.open.set(info.id, p)
  }

  /** The agent finished: snapshot again and keep the run if anything changed. */
  async finish(sessionId: string): Promise<AgentRun | null> {
    const p = this.open.get(sessionId)
    if (!p) return null
    this.open.delete(sessionId)
    const run = await p
    if (!run) return null
    try {
      const after = await snapshotTree(run.cwd)
      if (after === run.before) {
        await G.git(run.cwd, ['update-ref', '-d', `refs/pod/runs/${run.id}/before`]).catch(() => undefined)
        return null
      }
      await keep(run.cwd, run.id, 'after', after)
      const done: AgentRun = {
        ...run,
        after,
        endedAt: Date.now(),
        prompt: this.promptOf(sessionId)?.slice(0, 2000),
        files: await runFiles(run.cwd, run.before, after),
        // Keep the store lean: the timeline only needs the most recent calls.
        events: (this.events.get(sessionId) ?? []).slice(-300)
      }
      this.events.delete(sessionId)
      extraStore.saveRun(done)
      this.emit(done)
      return done
    } catch (e) {
      log.warn('run finish failed', e)
      return null
    }
  }

  update(id: string, patch: Partial<AgentRun>): AgentRun {
    const run = this.get(id)
    if (!run) throw new Error('That run no longer exists.')
    const next = { ...run, ...patch }
    extraStore.saveRun(next)
    this.emit(next)
    return next
  }

  async diff(id: string, file: string): Promise<string> {
    const run = this.require(id)
    return G.git(run.cwd, ['diff', '--no-color', '-M', run.before, run.after!, '--', file])
  }

  /** Puts the run's files back as they were before it. Later edits to those files are lost. */
  async revert(id: string): Promise<AgentRun> {
    const run = this.require(id)
    const restore = run.files.filter((f) => f.status !== 'A').map((f) => f.path)
    // Renamed files: the old path comes back from the before tree, the new one is removed.
    const added = run.files.filter((f) => f.status === 'A' || f.status === 'R').map((f) => f.path)
    const renamedFrom = (await G.git(run.cwd, ['diff', '--name-status', '-M', run.before, run.after!]))
      .split('\n')
      .filter((l) => l.startsWith('R'))
      .map((l) => l.split('\t')[1])
    const fromBefore = [...restore.filter((p) => !added.includes(p)), ...renamedFrom]
    if (fromBefore.length) await G.git(run.cwd, ['restore', `--source=${run.before}`, '--worktree', '--', ...fromBefore])
    for (const p of added) {
      const abs = join(run.cwd, p)
      if (!isInside(run.cwd, abs) || abs === run.cwd) continue
      await rm(abs, { force: true })
    }
    return this.update(id, { outcome: 'reverted', reviewed: true })
  }

  /** Commits exactly the files this run changed, under the user's git identity. */
  async commit(id: string, message: string): Promise<{ run: AgentRun; summary: string }> {
    const run = this.require(id)
    const paths = run.files.map((f) => f.path)
    const renamedFrom = (await G.git(run.cwd, ['diff', '--name-status', '-M', run.before, run.after!]))
      .split('\n')
      .filter((l) => l.startsWith('R'))
      .map((l) => l.split('\t')[1])
    if (!message.trim()) throw new Error('Write a commit message first.')
    const all = [...paths, ...renamedFrom]
    await G.git(run.cwd, ['add', '-A', '--', ...all])
    // Only these paths: anything else the user had staged stays staged and uncommitted.
    await G.git(run.cwd, ['commit', '-m', message, '--', ...all])
    const summary = (await G.git(run.cwd, ['log', '-1', '--format=%h %s'])).trim()
    return { run: this.update(id, { outcome: 'committed', reviewed: true }), summary }
  }

  async remove(id: string): Promise<void> {
    const run = this.get(id)
    if (!run) return
    if (existsSync(run.cwd)) {
      for (const w of ['before', 'after']) await G.git(run.cwd, ['update-ref', '-d', `refs/pod/runs/${id}/${w}`]).catch(() => undefined)
    }
    extraStore.removeRun(id)
    this.emit(null, id)
  }

  private require(id: string): AgentRun {
    const run = this.get(id)
    if (!run || !run.after) throw new Error('That run no longer exists.')
    if (!existsSync(run.cwd)) throw new Error('The folder of that run no longer exists.')
    return run
  }
}
