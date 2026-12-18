import type { AutopilotItem, Project, PullRequestInfo, SessionInfo, SessionStatus, WorkItem } from '@shared/types'
import { isDue } from './lib/schedule'
import { log } from './log'
import { extraStore, store } from './store'

export interface AutomationDeps {
  workItems(project: Project): Promise<{ source: 'azure' | 'github'; items: WorkItem[] }>
  startWorkItem(projectId: string, item: WorkItem, agent: string): Promise<SessionInfo>
  pullRequest(cwd: string): Promise<PullRequestInfo | null>
  session(id: string): SessionInfo | undefined
  status(id: string): SessionStatus | undefined
  sendText(sessionId: string, text: string): void
  notify(title: string, body: string, sessionId?: string): void
  startSession(projectId: string, agent: string, worktree: boolean): Promise<SessionInfo>
  runShortcut(sessionId: string, shortcutId: string): Promise<string>
  waitReady(info: SessionInfo): Promise<void>
  emit(projectId: string, items: AutopilotItem[]): void
}

const idleStates = new Set(['done', 'idle'])

/** Picks up ai-ready work items, runs agents on them and feeds pull request comments back. */
export class Autopilot {
  private lastFetch = new Map<string, number>()
  private busy = new Set<string>()
  private timer: NodeJS.Timeout

  constructor(private deps: AutomationDeps) {
    this.timer = setInterval(() => void this.tickAll(), 60_000)
  }

  stop(): void {
    clearInterval(this.timer)
  }

  items(projectId: string): AutopilotItem[] {
    return extraStore.autopilot(projectId)
  }

  private save(projectId: string, items: AutopilotItem[]): void {
    extraStore.saveAutopilot(projectId, items)
    this.deps.emit(projectId, items)
  }

  async tickAll(): Promise<void> {
    for (const p of store.projects()) if (p.autopilot?.enabled) await this.tick(p.id, false)
  }

  /** One pass for a project. `force` ignores the interval (the "Check now" button). */
  async tick(projectId: string, force: boolean): Promise<void> {
    const project = store.findProject(projectId)
    const cfg = project?.autopilot
    if (!project || !cfg || this.busy.has(projectId)) return
    if (!cfg.enabled && !force) return
    // Unattended automation never runs a repo's own actions until the user trusts it.
    if (!store.isTrusted(projectId)) {
      if (force) throw new Error('Trust this project before turning on Autopilot: it would run the repo\'s own skills and commands unattended.')
      return
    }
    this.busy.add(projectId)
    try {
      const items = this.items(projectId).map((i) => ({ ...i }))
      const due = force || Date.now() - (this.lastFetch.get(projectId) ?? 0) >= cfg.intervalMin * 60_000

      // 1. Sessions that ended without a pull request.
      for (const it of items) {
        if (it.state === 'running' && it.sessionId && !this.deps.session(it.sessionId)) it.state = 'stopped'
      }

      if (due) {
        this.lastFetch.set(projectId, Date.now())
        // 2. Pull requests opened by the agents, and new review comments on them.
        for (const it of items.filter((x) => (x.state === 'running' || x.state === 'pr') && x.cwd)) {
          const pr = await this.deps.pullRequest(it.cwd!).catch(() => null)
          if (!pr) continue
          if (it.state === 'running') {
            it.state = 'pr'
            it.prUrl = pr.url
            this.deps.notify(`PR ready: ${it.title}`, `${project.name}: ${pr.url}`, it.sessionId)
          }
          const fresh = pr.comments.filter((c) => !c.resolved && !it.seenComments.includes(c.id))
          const sid = it.sessionId
          const st = sid ? this.deps.status(sid) : undefined
          if (fresh.length && sid && this.deps.session(sid) && st && idleStates.has(st.state)) {
            const text = `New review comments on your pull request: ${fresh
              .map((c, i) => `(${i + 1}) ${c.author}${c.path ? ` on ${c.path}${c.line ? `:${c.line}` : ''}` : ''}: ${c.body.replace(/\s+/g, ' ').trim()}`)
              .join(' ')} Address them, push, and reply briefly to each.`
            this.deps.sendText(sid, text)
            it.seenComments.push(...fresh.map((c) => c.id))
            this.deps.notify(`${fresh.length} review comment(s) sent to the agent`, it.title, sid)
          }
        }

        // 3. Start new work up to the concurrency limit.
        if (cfg.enabled) {
          const running = items.filter((x) => x.state === 'running').length
          const free = cfg.concurrency - running
          if (free > 0) {
            const { source, items: available } = await this.deps.workItems(project)
            const handled = new Set(items.map((i) => `${i.source}:${i.itemId}`))
            for (const w of available.filter((x) => !handled.has(`${source}:${x.id}`)).slice(0, free)) {
              const entry: AutopilotItem = { itemId: w.id, title: w.title, source, state: 'running', seenComments: [], startedAt: Date.now() }
              try {
                const s = await this.deps.startWorkItem(projectId, w, cfg.agent)
                entry.sessionId = s.id
                entry.branch = s.worktree?.branch
                entry.cwd = s.cwd
                log.info(`autopilot started ${source} ${w.id} in ${s.worktree?.branch}`)
              } catch (e) {
                entry.state = 'failed'
                entry.error = (e as Error).message
                log.warn('autopilot could not start', w.id, e)
              }
              items.push(entry)
            }
          }
        }
      }
      this.save(projectId, items)
    } catch (e) {
      log.warn('autopilot tick failed', e)
      throw e
    } finally {
      this.busy.delete(projectId)
    }
  }

  /** Forget an item so autopilot may pick it up again. */
  forget(projectId: string, itemId: string): void {
    this.save(
      projectId,
      this.items(projectId).filter((i) => i.itemId !== itemId)
    )
  }
}

/** Runs scheduled routines while Lorca is running. */
export class Scheduler {
  private timer: NodeJS.Timeout

  constructor(private deps: AutomationDeps) {
    this.timer = setInterval(() => void this.tick(new Date()), 30_000)
  }

  stop(): void {
    clearInterval(this.timer)
  }

  async tick(now: Date): Promise<void> {
    for (const s of store.settings().schedules) if (isDue(s, now)) await this.run(s.id).catch((e) => log.warn('schedule failed', s.label, e))
  }

  async run(id: string): Promise<SessionInfo> {
    const s = store.settings().schedules.find((x) => x.id === id)
    if (!s) throw new Error('Unknown schedule.')
    if (!store.isTrusted(s.projectId)) throw new Error('This project is not trusted; its scheduled routine was not run.')
    extraStore.markScheduleRun(id, Date.now())
    const info = await this.deps.startSession(s.projectId, s.agent, s.worktree)
    log.info(`schedule "${s.label}" started ${info.id}`)
    await this.deps.waitReady(info)
    await this.deps.runShortcut(info.id, s.shortcutId)
    const project = store.findProject(s.projectId)
    this.deps.notify(`Scheduled: ${s.label}`, `Started in ${project?.name ?? 'project'}.`, info.id)
    return info
  }
}
