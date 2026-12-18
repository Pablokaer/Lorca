import { isAbsolute, relative, resolve } from 'node:path'

/** True when `target` is `root` itself or somewhere below it. */
export function isInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Folder name git would use for a clone URL, or null if the URL looks wrong. */
export function repoNameFromUrl(url: string): string | null {
  const trimmed = url.trim()
  const looksLikeGit =
    /^(https?|ssh|git|file):\/\/\S+$/i.test(trimmed) || /^[\w.-]+@[\w.-]+:\S+$/.test(trimmed)
  if (!looksLikeGit) return null
  const last = trimmed.replace(/\/+$/, '').split(/[/:]/).pop() ?? ''
  const name = last.replace(/\.git$/i, '')
  return /^[\w.-]+$/.test(name) && name !== '.' && name !== '..' ? name : null
}
