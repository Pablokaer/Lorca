import type { RemoteHost } from '@shared/types'

export interface RemoteInfo {
  host: RemoteHost
  /** GitHub / GitLab owner, or Azure organisation. */
  owner: string
  repo: string
  /** Azure only. */
  project?: string
  /** Azure only: https://dev.azure.com/<org> or https://<org>.visualstudio.com */
  orgUrl?: string
  /** Base web URL of the repository. */
  webUrl: string
}

export function parseRemote(url: string): RemoteInfo | null {
  const u = url.trim().replace(/\.git$/, '').replace(/\/+$/, '')
  let m: RegExpExecArray | null

  // Azure DevOps (https, with or without user@, and ssh v3)
  if ((m = /^https:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+)$/i.exec(u)))
    return azure(`https://dev.azure.com/${m[1]}`, m[1], m[2], m[3])
  if ((m = /^(?:ssh:\/\/)?git@ssh\.dev\.azure\.com(?::22)?[:/]v3\/([^/]+)\/([^/]+)\/([^/]+)$/i.exec(u)))
    return azure(`https://dev.azure.com/${m[1]}`, m[1], m[2], m[3])
  if ((m = /^https:\/\/(?:[^@/]+@)?([^.]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+)$/i.exec(u)))
    return azure(`https://${m[1]}.visualstudio.com`, m[1], m[2], m[3])

  // Azure DevOps Server (on-premises): https://host/<collection path>/<project>/_git/<repo>
  if ((m = /^(https?):\/\/(?:[^@/]+@)?([^/]+(?:\/[^/]+)*?)\/([^/]+)\/_git\/([^/]+)$/i.exec(u)))
    return azure(`${m[1]}://${m[2]}`, m[2].split('/').pop()!, m[3], m[4])

  // GitHub / GitLab / others: https://host/owner/repo or git@host:owner/repo
  if ((m = /^(?:https?|ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)\/([^/]+)$/i.exec(u)) ||
      (m = /^[\w.-]+@([^:]+):(.+)\/([^/]+)$/.exec(u))) {
    const domain = m[1].toLowerCase()
    const host: RemoteHost = domain === 'github.com' ? 'github' : domain.includes('gitlab') ? 'gitlab' : 'other'
    return { host, owner: m[2], repo: m[3], webUrl: `https://${domain}/${m[2]}/${m[3]}` }
  }
  return null
}

function azure(orgUrl: string, org: string, project: string, repo: string): RemoteInfo {
  const p = decodeURIComponent(project)
  const r = decodeURIComponent(repo)
  return {
    host: 'azure',
    owner: org,
    project: p,
    repo: r,
    orgUrl,
    webUrl: `${orgUrl}/${encodeURIComponent(p)}/_git/${encodeURIComponent(r)}`
  }
}

/** Web page where a pull request from `branch` into `base` can be opened by hand. */
export function newPullRequestUrl(r: RemoteInfo, base: string, branch: string): string {
  switch (r.host) {
    case 'github':
      return `${r.webUrl}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}?expand=1`
    case 'azure':
      return `${r.webUrl}/pullrequestcreate?sourceRef=${encodeURIComponent(branch)}&targetRef=${encodeURIComponent(base)}`
    case 'gitlab':
      return `${r.webUrl}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(branch)}&merge_request[target_branch]=${encodeURIComponent(base)}`
    default:
      return r.webUrl
  }
}

/** Parses `git diff --numstat` output. Binary files report "-" and count as 0. */
export function parseNumstat(out: string): { path: string; added: number; removed: number }[] {
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [a, r, ...rest] = line.split('\t')
      let path = rest.join('\t')
      // Renames: "old => new" or "dir/{old => new}/file"
      const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(path)
      if (brace) path = `${brace[1]}${brace[3]}${brace[4]}`.replace(/\/\//g, '/')
      else if (path.includes(' => ')) path = path.split(' => ')[1]
      return { path, added: a === '-' ? 0 : Number(a), removed: r === '-' ? 0 : Number(r) }
    })
}
