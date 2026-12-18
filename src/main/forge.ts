import { execFile } from 'node:child_process'
import type { PullRequestInfo, ReviewComment, WorkItem } from '@shared/types'
import * as G from './git'
import { newPullRequestUrl, parseRemote, type RemoteInfo } from './lib/remote'
import { store } from './store'

/** Code hosts: GitHub through the gh CLI, Azure DevOps through its REST API and a PAT. */

export class ForgeError extends Error {}

function gh(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'gh',
      args,
      { cwd, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout)
        if ((err as NodeJS.ErrnoException).code === 'ENOENT')
          return reject(new ForgeError('The GitHub CLI (gh) is not installed. Install it from cli.github.com and run "gh auth login".'))
        const msg = (stderr || stdout || err.message).trim()
        if (/auth login|not logged in|authentication/i.test(msg))
          return reject(new ForgeError('The GitHub CLI is not signed in. Run "gh auth login" in a terminal.'))
        reject(new ForgeError(msg.split('\n').slice(-4).join('\n')))
      }
    )
  })
}

// ---------------------------------------------------------------------------
// Azure DevOps REST
// ---------------------------------------------------------------------------

function azureAuth(): string {
  const pat = store.getSecret('azurePat')
  if (!pat) throw new ForgeError('Add an Azure DevOps personal access token in Settings first.')
  return 'Basic ' + Buffer.from(':' + pat).toString('base64')
}

async function azureFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: azureAuth(), 'Content-Type': 'application/json', Accept: 'application/json', ...init.headers },
    signal: AbortSignal.timeout(20000)
  })
  if (res.status === 401 || res.status === 203)
    throw new ForgeError('Azure DevOps rejected the token. Check that it is valid and has Work Items (read) and Code (read & write) scopes.')
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let msg = text
    try {
      msg = JSON.parse(text).message ?? text
    } catch {
      /* not JSON */
    }
    throw new ForgeError(`Azure DevOps error ${res.status}: ${msg.slice(0, 300)}`)
  }
  return (await res.json()) as T
}

/** Azure target for a project: from its git remote, else from Settings. */
function azureTarget(remote: RemoteInfo | null): { orgUrl: string; project: string } {
  if (remote?.host === 'azure' && remote.orgUrl && remote.project) return { orgUrl: remote.orgUrl, project: remote.project }
  const s = store.settings().azure
  if (!s.orgUrl || !s.project) throw new ForgeError('Set the Azure DevOps organisation URL and project in Settings.')
  return { orgUrl: s.orgUrl, project: s.project }
}

const API = 'api-version=7.1'
const enc = encodeURIComponent

// ---------------------------------------------------------------------------
// Work items
// ---------------------------------------------------------------------------

export async function listWorkItems(cwd: string): Promise<{ source: 'azure' | 'github'; items: WorkItem[] }> {
  const remote = parseRemote((await G.remoteUrl(cwd)) ?? '')
  const s = store.settings().azure
  const useAzure = remote?.host === 'azure' || (remote?.host !== 'github' && !!s.orgUrl)
  if (useAzure) return { source: 'azure', items: await azureWorkItems(remote) }
  if (remote?.host === 'github') return { source: 'github', items: await githubIssues(cwd) }
  throw new ForgeError('This project has no GitHub or Azure DevOps remote, and Azure DevOps is not set up in Settings.')
}

async function azureWorkItems(remote: RemoteInfo | null): Promise<WorkItem[]> {
  const { orgUrl, project } = azureTarget(remote)
  const where = store.settings().azure.query
  const wiql = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND (${where}) ORDER BY [System.ChangedDate] DESC`
  const res = await azureFetch<{ workItems: { id: number }[] }>(`${orgUrl}/${enc(project)}/_apis/wit/wiql?$top=50&${API}`, {
    method: 'POST',
    body: JSON.stringify({ query: wiql })
  })
  const ids = res.workItems.slice(0, 50).map((w) => w.id)
  if (!ids.length) return []
  const fields = ['System.Title', 'System.State', 'System.WorkItemType', 'System.AssignedTo', 'System.Tags'].join(',')
  const items = await azureFetch<{ value: { id: number; fields: Record<string, unknown> }[] }>(
    `${orgUrl}/${enc(project)}/_apis/wit/workitems?ids=${ids.join(',')}&fields=${fields}&${API}`
  )
  const byId = new Map(items.value.map((w) => [w.id, w]))
  return ids
    .map((id) => byId.get(id))
    .filter((w): w is { id: number; fields: Record<string, unknown> } => !!w)
    .map((w) => {
      const f = w.fields
      const assigned = f['System.AssignedTo'] as { displayName?: string } | string | undefined
      return {
        id: String(w.id),
        title: String(f['System.Title'] ?? ''),
        state: String(f['System.State'] ?? ''),
        type: String(f['System.WorkItemType'] ?? ''),
        assignedTo: typeof assigned === 'string' ? assigned : assigned?.displayName,
        tags: String(f['System.Tags'] ?? '')
          .split(';')
          .map((t) => t.trim())
          .filter(Boolean),
        url: `${orgUrl}/${enc(project)}/_workitems/edit/${w.id}`,
        source: 'azure' as const
      }
    })
}

async function githubIssues(cwd: string): Promise<WorkItem[]> {
  const out = await gh(cwd, ['issue', 'list', '--state', 'open', '--limit', '50', '--json', 'number,title,state,url,labels,assignees'])
  const list = JSON.parse(out) as {
    number: number
    title: string
    state: string
    url: string
    labels: { name: string }[]
    assignees: { login: string }[]
  }[]
  return list.map((i) => ({
    id: String(i.number),
    title: i.title,
    state: i.state,
    type: 'Issue',
    url: i.url,
    assignedTo: i.assignees[0]?.login,
    tags: i.labels.map((l) => l.name),
    source: 'github' as const
  }))
}

// ---------------------------------------------------------------------------
// Pull requests
// ---------------------------------------------------------------------------

export interface PrResult {
  url: string
  /** False when Lorca could not create it and opened the web page instead. */
  created: boolean
}

/** Pushes `cwd`'s branch and opens a pull request into `base`. */
export async function createPullRequest(cwd: string, base: string, force = false): Promise<PrResult> {
  const branch = await G.currentBranch(cwd)
  if (branch === base) throw new ForgeError(`You are on ${base}; create a branch for the pull request first.`)
  await G.push(cwd, force ? { POD_SKIP_SECRET_CHECK: '1' } : undefined)
  const remote = parseRemote((await G.remoteUrl(cwd)) ?? '')
  if (!remote) throw new ForgeError('This repository has no remote that Lorca recognises.')
  const subject = (await G.git(cwd, ['log', '-1', '--format=%s'])).trim()
  const body = (await G.git(cwd, ['log', '--format=- %s', `${base}..HEAD`]).catch(() => '')).trim()

  if (remote.host === 'github') {
    try {
      const out = await gh(cwd, ['pr', 'create', '--base', base, '--head', branch, '--title', subject, '--body', body || subject])
      const url = out.trim().split('\n').pop() ?? ''
      return { url, created: true }
    } catch (e) {
      if (/already exists/i.test((e as Error).message)) {
        const url = (await gh(cwd, ['pr', 'view', branch, '--json', 'url', '--jq', '.url'])).trim()
        return { url, created: true }
      }
      if (e instanceof ForgeError && /not installed|not signed in/.test(e.message))
        return { url: newPullRequestUrl(remote, base, branch), created: false }
      throw e
    }
  }
  if (remote.host === 'azure' && store.getSecret('azurePat')) {
    const pr = await azureFetch<{ pullRequestId: number }>(
      `${remote.orgUrl}/${enc(remote.project!)}/_apis/git/repositories/${enc(remote.repo)}/pullrequests?${API}`,
      {
        method: 'POST',
        body: JSON.stringify({
          sourceRefName: `refs/heads/${branch}`,
          targetRefName: `refs/heads/${base}`,
          title: subject,
          description: body || subject
        })
      }
    ).catch(async (e) => {
      // 409: a PR for this branch already exists.
      if (/409/.test((e as Error).message)) {
        const existing = await azurePrForBranch(remote, branch)
        if (existing) return { pullRequestId: existing.number }
      }
      throw e
    })
    return { url: `${remote.webUrl}/pullrequest/${pr.pullRequestId}`, created: true }
  }
  return { url: newPullRequestUrl(remote, base, branch), created: false }
}

export async function pullRequestForBranch(cwd: string): Promise<PullRequestInfo | null> {
  const branch = await G.currentBranch(cwd)
  const remote = parseRemote((await G.remoteUrl(cwd)) ?? '')
  if (!remote) throw new ForgeError('This repository has no GitHub or Azure DevOps remote.')
  if (remote.host === 'github') return githubPr(cwd, branch, remote)
  if (remote.host === 'azure') return azurePrForBranch(remote, branch)
  throw new ForgeError('Pull request review works with GitHub and Azure DevOps remotes.')
}

async function githubPr(cwd: string, branch: string, remote: RemoteInfo): Promise<PullRequestInfo | null> {
  let pr: { number: number; title: string; url: string; state: string; reviews: GhReview[]; comments: GhComment[] }
  try {
    pr = JSON.parse(await gh(cwd, ['pr', 'view', branch, '--json', 'number,title,url,state,reviews,comments']))
  } catch (e) {
    if (/no pull requests found/i.test((e as Error).message)) return null
    throw e
  }
  const inline = JSON.parse(
    await gh(cwd, ['api', `repos/${remote.owner}/${remote.repo}/pulls/${pr.number}/comments?per_page=100`])
  ) as GhInline[]
  const comments: ReviewComment[] = [
    ...pr.reviews
      .filter((r) => r.body?.trim())
      .map((r) => ({
        id: `review-${r.id ?? r.submittedAt}`,
        author: r.author?.login ?? 'reviewer',
        body: r.body,
        resolved: false,
        createdAt: r.submittedAt ?? ''
      })),
    ...pr.comments.map((c) => ({
      id: `comment-${c.id ?? c.createdAt}`,
      author: c.author?.login ?? 'someone',
      body: c.body,
      url: c.url,
      resolved: false,
      createdAt: c.createdAt ?? ''
    })),
    ...inline.map((c) => ({
      id: `inline-${c.id}`,
      author: c.user?.login ?? 'reviewer',
      body: c.body,
      path: c.path,
      line: c.line ?? c.original_line ?? undefined,
      url: c.html_url,
      resolved: false,
      createdAt: c.created_at
    }))
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return { number: pr.number, title: pr.title, url: pr.url, state: pr.state, source: 'github', comments }
}

interface GhReview {
  id?: string
  author?: { login: string }
  body: string
  submittedAt?: string
}
interface GhComment {
  id?: string
  author?: { login: string }
  body: string
  url?: string
  createdAt?: string
}
interface GhInline {
  id: number
  user?: { login: string }
  body: string
  path: string
  line?: number | null
  original_line?: number | null
  html_url: string
  created_at: string
}

async function azurePrForBranch(remote: RemoteInfo, branch: string): Promise<PullRequestInfo | null> {
  const base = `${remote.orgUrl}/${enc(remote.project!)}/_apis/git/repositories/${enc(remote.repo)}`
  const list = await azureFetch<{ value: { pullRequestId: number; title: string; status: string }[] }>(
    `${base}/pullrequests?searchCriteria.sourceRefName=${enc(`refs/heads/${branch}`)}&searchCriteria.status=active&${API}`
  )
  const pr = list.value[0]
  if (!pr) return null
  const threads = await azureFetch<{ value: AzThread[] }>(`${base}/pullrequests/${pr.pullRequestId}/threads?${API}`)
  const comments: ReviewComment[] = []
  for (const t of threads.value) {
    if (t.isDeleted) continue
    for (const c of t.comments ?? []) {
      if (c.commentType === 'system' || c.isDeleted || !c.content?.trim()) continue
      comments.push({
        id: `${t.id}-${c.id}`,
        author: c.author?.displayName ?? 'reviewer',
        body: c.content,
        path: t.threadContext?.filePath?.replace(/^\//, ''),
        line: t.threadContext?.rightFileStart?.line ?? t.threadContext?.leftFileStart?.line,
        url: `${remote.webUrl}/pullrequest/${pr.pullRequestId}?discussionId=${t.id}`,
        resolved: !!t.status && t.status !== 'active' && t.status !== 'pending',
        createdAt: c.publishedDate ?? ''
      })
    }
  }
  return {
    number: pr.pullRequestId,
    title: pr.title,
    url: `${remote.webUrl}/pullrequest/${pr.pullRequestId}`,
    state: pr.status,
    source: 'azure',
    comments
  }
}

interface AzThread {
  id: number
  status?: string
  isDeleted?: boolean
  threadContext?: { filePath?: string; rightFileStart?: { line: number }; leftFileStart?: { line: number } }
  comments?: {
    id: number
    content?: string
    commentType?: string
    isDeleted?: boolean
    publishedDate?: string
    author?: { displayName: string }
  }[]
}

/** Quick check used by Settings: lists one work item to prove the token and project work. */
export async function testAzure(): Promise<string> {
  const { orgUrl, project } = azureTarget(null)
  const res = await azureFetch<{ name: string }>(`${orgUrl}/_apis/projects/${enc(project)}?${API}`)
  return `Connected to ${res.name}.`
}
