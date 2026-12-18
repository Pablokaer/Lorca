import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { RepoStatus, WorktreeInfo } from '@shared/types'
import { parseStatus, parseWorktreeList, type WorktreeEntry } from './lib/gitParse'
import { isInside, repoNameFromUrl } from './lib/paths'

const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }

export class GitError extends Error {
  constructor(
    message: string,
    public code: number | null,
    public stderr: string
  ) {
    super(message)
  }
}

/** Runs git and resolves stdout. Rejects with git's own message on failure. */
export function git(cwd: string, args: string[], okCodes: number[] = [0], extraEnv?: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, env: { ...process.env, ...GIT_ENV, ...extraEnv }, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : null) : 0
        if (code !== null && okCodes.includes(code)) return resolve(stdout)
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT')
          return reject(new GitError('git is not installed or not on PATH.', null, ''))
        if (/Please tell me who you are|unable to auto-detect email/.test(stderr))
          return reject(
            new GitError(
              'Git does not know who you are yet. Run once in a terminal:\n  git config --global user.name "Your Name"\n  git config --global user.email you@example.com',
              code,
              stderr
            )
          )
        const msg = (stderr || stdout || String(err)).trim().split('\n').slice(-6).join('\n')
        reject(new GitError(msg, code, stderr))
      }
    )
  })
}

/** Clones `url` into `parentDir/<repo-name>` and returns the new folder. */
export function cloneRepo(
  url: string,
  parentDir: string,
  onLine: (line: string) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    const name = repoNameFromUrl(url)
    if (!name) return reject(new Error('That does not look like a git URL.'))
    const target = join(parentDir, name)
    if (existsSync(target)) return reject(new Error(`A folder named "${name}" already exists in ${parentDir}.`))
    mkdirSync(parentDir, { recursive: true })

    // "--" stops a crafted URL from being read as a git option.
    const child = spawn('git', ['clone', '--progress', '--', url.trim(), target], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      windowsHide: true
    })
    let lastLines: string[] = []
    const relay = (buf: Buffer): void => {
      for (const line of buf.toString().split(/[\r\n]+/)) {
        if (!line.trim()) continue
        onLine(line.trim())
        lastLines = [...lastLines.slice(-4), line.trim()]
      }
    }
    child.stdout.on('data', relay)
    child.stderr.on('data', relay)
    child.on('error', (err) =>
      reject(new Error(`Could not run git (${err.message}). Is git installed and on PATH?`))
    )
    child.on('close', (code) => {
      if (code === 0) return resolve(target)
      // A failed clone can leave a partial folder behind.
      rm(target, { recursive: true, force: true }).finally(() =>
        reject(new Error(`git clone failed:\n${lastLines.join('\n')}`))
      )
    })
  })
}

export async function isRepo(cwd: string): Promise<boolean> {
  try {
    return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'
  } catch {
    return false
  }
}

export async function status(cwd: string): Promise<RepoStatus> {
  if (!(await isRepo(cwd))) return { isRepo: false, branch: '', ahead: 0, behind: 0, files: [] }
  const out = await git(cwd, ['status', '--porcelain=v1', '-z', '--branch'])
  return { isRepo: true, ...parseStatus(out) }
}

async function hasHead(cwd: string): Promise<boolean> {
  try {
    await git(cwd, ['rev-parse', '--verify', '-q', 'HEAD'])
    return true
  } catch {
    return false
  }
}

export async function diffFile(
  cwd: string,
  file: string,
  opts: { staged: boolean; untracked: boolean }
): Promise<string> {
  if (opts.untracked) return newFileDiff(cwd, file)
  const args = ['diff', '--no-color', '-M']
  if (opts.staged) args.push('--cached')
  return git(cwd, [...args, '--', file])
}

/** A unified diff for a file git does not track yet (portable, unlike --no-index /dev/null). */
async function newFileDiff(cwd: string, file: string): Promise<string> {
  const abs = join(cwd, file)
  if (!isInside(cwd, abs)) throw new Error('Path is outside the repository.')
  const info = await stat(abs)
  const header = `diff --git a/${file} b/${file}\nnew file\n--- /dev/null\n+++ b/${file}\n`
  if (info.isDirectory()) return `${header}(folder)`
  if (info.size > 1024 * 1024) return `${header}(file is larger than 1 MB, not shown)`
  const buf = await readFile(abs)
  if (buf.includes(0)) return `${header}Binary file`
  const lines = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return `${header}@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`
}

export async function stage(cwd: string, files: string[]): Promise<void> {
  if (files.length) await git(cwd, ['add', '-A', '--', ...files])
}

export async function unstage(cwd: string, files: string[]): Promise<void> {
  if (!files.length) return
  if (await hasHead(cwd)) await git(cwd, ['restore', '--staged', '--', ...files])
  else await git(cwd, ['rm', '--cached', '-r', '-q', '--', ...files])
}

/** Throws away working-tree changes. Untracked files are deleted. */
export async function discard(cwd: string, files: { path: string; untracked: boolean }[]): Promise<void> {
  const tracked = files.filter((f) => !f.untracked).map((f) => f.path)
  if (tracked.length) {
    if (await hasHead(cwd)) await git(cwd, ['restore', '--staged', '--worktree', '--source=HEAD', '--', ...tracked])
    else await git(cwd, ['restore', '--worktree', '--', ...tracked])
  }
  for (const f of files.filter((x) => x.untracked)) {
    const abs = join(cwd, f.path)
    if (!isInside(cwd, abs) || abs === cwd) throw new Error(`Refusing to delete ${f.path}.`)
    await rm(abs, { recursive: true, force: true })
  }
}

/** Commits what is staged, under the git identity the user already configured. */
export async function commit(cwd: string, message: string): Promise<string> {
  if (!message.trim()) throw new Error('Write a commit message first.')
  await git(cwd, ['commit', '-m', message])
  return (await git(cwd, ['log', '-1', '--format=%h %s'])).trim()
}

export async function push(cwd: string, env?: Record<string, string>): Promise<string> {
  const st = await status(cwd)
  if (!st.isRepo) throw new Error('Not a git repository.')
  const remotes = (await git(cwd, ['remote'])).split('\n').filter(Boolean)
  if (!remotes.length) throw new Error('This repository has no remote to push to.')
  const args = st.upstream ? ['push'] : ['push', '-u', remotes.includes('origin') ? 'origin' : remotes[0], 'HEAD']
  const out = await git(cwd, [...args, '--porcelain'], [0], env).catch((e: Error) => {
    if (/Lorca secret check/.test(e.message)) throw new Error(`SECRETS-HOOK:${e.message}`)
    throw e
  })
  return out.trim().split('\n').slice(-3).join('\n') || 'Pushed.'
}

export async function currentBranch(cwd: string): Promise<string> {
  const b = (await git(cwd, ['branch', '--show-current'])).trim()
  return b || (await git(cwd, ['rev-parse', '--short', 'HEAD'])).trim()
}

export async function listWorktrees(repo: string): Promise<WorktreeEntry[]> {
  if (!(await isRepo(repo))) return []
  return parseWorktreeList(await git(repo, ['worktree', 'list', '--porcelain']))
}

async function branchExists(repo: string, branch: string): Promise<boolean> {
  try {
    await git(repo, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])
    return true
  } catch {
    return false
  }
}

/** Creates a new branch from the repo's current branch, checked out in its own folder. */
export async function addWorktree(repo: string, parentDir: string, slug: string): Promise<WorktreeInfo> {
  if (!(await hasHead(repo)))
    throw new Error('This repository has no commits yet. Make a first commit before using worktrees.')
  const base = await currentBranch(repo)
  let branch = `pod/${slug}`
  let n = 2
  while ((await branchExists(repo, branch)) || existsSync(join(parentDir, branch.replace('/', '-')))) {
    branch = `pod/${slug}-${n++}`
  }
  const path = join(parentDir, branch.replace('/', '-'))
  mkdirSync(parentDir, { recursive: true })
  await git(repo, ['worktree', 'add', '-b', branch, path, base])
  return { path, branch, base }
}

/** Removes a worktree folder. The branch is kept, so no commits are lost. */
export async function removeWorktree(repo: string, path: string, force: boolean): Promise<void> {
  await git(repo, ['worktree', 'remove', ...(force ? ['--force'] : []), path])
  await git(repo, ['worktree', 'prune'])
}

export async function commitsAhead(cwd: string, base: string): Promise<string[]> {
  try {
    const out = await git(cwd, ['log', '--oneline', '--no-color', `${base}..HEAD`])
    return out.split('\n').filter(Boolean)
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------
// Merge, pull requests and comparing worktrees
// ---------------------------------------------------------------------------

export async function remoteUrl(cwd: string, name = 'origin'): Promise<string | null> {
  try {
    return (await git(cwd, ['remote', 'get-url', name])).trim() || null
  } catch {
    const remotes = (await git(cwd, ['remote']).catch(() => '')).split('\n').filter(Boolean)
    if (!remotes.length || remotes[0] === name) return null
    return (await git(cwd, ['remote', 'get-url', remotes[0]]).catch(() => '')).trim() || null
  }
}

/**
 * Merges `branch` into `base` in the project's main checkout. The checkout must be on
 * `base` and clean; on conflicts the merge is aborted and nothing changes.
 */
export async function mergeInto(repo: string, base: string, branch: string): Promise<string> {
  const st = await status(repo)
  if (st.branch !== base)
    throw new Error(`The main checkout is on "${st.branch}", not "${base}". Switch it to ${base} first.`)
  if (st.files.some((f) => !f.untracked))
    throw new Error(`The main checkout has uncommitted changes. Commit or stash them before merging.`)
  try {
    await git(repo, ['merge', '--no-ff', '--no-edit', branch])
  } catch (e) {
    await git(repo, ['merge', '--abort']).catch(() => undefined)
    const msg = (e as Error).message
    throw new Error(/CONFLICT/.test(msg) ? `Merge conflicts; nothing was changed.\n${msg}` : msg)
  }
  return (await git(repo, ['log', '-1', '--format=%h %s'])).trim()
}

/** Changes on `cwd` relative to `base`: committed and uncommitted, including new files. */
export async function changesSince(
  cwd: string,
  base: string
): Promise<{ files: { path: string; added: number; removed: number; status: string }[]; commits: string[] }> {
  const { parseNumstat } = await import('./lib/remote')
  const mergeBase = (await git(cwd, ['merge-base', base, 'HEAD']).catch(() => '')).trim() || base
  const numstat = parseNumstat(await git(cwd, ['diff', '--numstat', '-M', mergeBase]))
  const nameStatus = await git(cwd, ['diff', '--name-status', '-M', mergeBase])
  const statusOf = new Map<string, string>()
  for (const line of nameStatus.split('\n').filter(Boolean)) {
    const parts = line.split('\t')
    statusOf.set(parts[parts.length - 1], parts[0][0])
  }
  const files = numstat.map((f) => ({ ...f, status: statusOf.get(f.path) ?? 'M' }))
  const st = await status(cwd)
  for (const f of st.files.filter((x) => x.untracked)) {
    if (f.path.endsWith('/')) {
      files.push({ path: f.path, added: 0, removed: 0, status: 'A' })
      continue
    }
    const text = await readFile(join(cwd, f.path), 'utf8').catch(() => '')
    files.push({ path: f.path, added: text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0, removed: 0, status: 'A' })
  }
  return { files, commits: await commitsAhead(cwd, mergeBase) }
}

/** Diff of one file between `base` and the working tree (or a new file). */
export async function diffSince(cwd: string, base: string, file: string): Promise<string> {
  const mergeBase = (await git(cwd, ['merge-base', base, 'HEAD']).catch(() => '')).trim() || base
  const tracked = (await git(cwd, ['ls-files', '--', file])).trim()
  if (!tracked) return diffFile(cwd, file, { staged: false, untracked: true })
  return git(cwd, ['diff', '--no-color', '-M', mergeBase, '--', file])
}

/** Diff of what a push would send: commits not on the upstream (or on any remote yet). */
export async function outgoingDiff(cwd: string): Promise<string> {
  const st = await status(cwd)
  if (!st.isRepo) return ''
  if (st.upstream) return git(cwd, ['diff', '--no-color', `${st.upstream}...HEAD`]).catch(() => '')
  return git(cwd, ['log', '-p', '--no-color', '--format=', 'HEAD', '--not', '--remotes']).catch(() => '')
}
