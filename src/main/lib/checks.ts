import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const NPM_DEFAULT_TEST = /no test specified/

/** Best guess at the command that checks a project's code (lint + tests), or null. */
export function detectCheckCommand(dir: string): string | null {
  const pkgFile = join(dir, 'package.json')
  if (existsSync(pkgFile)) {
    try {
      const scripts = (JSON.parse(readFileSync(pkgFile, 'utf8')).scripts ?? {}) as Record<string, string>
      const pm = existsSync(join(dir, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(dir, 'yarn.lock')) ? 'yarn' : 'npm'
      const run = (s: string): string => (pm === 'npm' ? (s === 'test' ? 'npm test' : `npm run ${s}`) : `${pm} ${s}`)
      const parts = ['lint', 'typecheck'].filter((s) => scripts[s]).map(run)
      if (scripts.test && !NPM_DEFAULT_TEST.test(scripts.test)) parts.push(run('test'))
      if (parts.length) return parts.join(' && ')
    } catch {
      /* unreadable package.json */
    }
  }
  const entries = safeList(dir)
  if (['pytest.ini', 'pyproject.toml', 'setup.cfg', 'tox.ini'].some((f) => entries.includes(f)) && entries.some((f) => f === 'tests' || f.startsWith('test')))
    return 'python -m pytest -q'
  if (entries.some((f) => f.endsWith('.sln') || f.endsWith('.csproj'))) return 'dotnet test'
  if (entries.includes('Cargo.toml')) return 'cargo test'
  if (entries.includes('go.mod')) return 'go test ./...'
  if (entries.includes('Makefile') && /^test:/m.test(readFileSync(join(dir, 'Makefile'), 'utf8'))) return 'make test'
  return null
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** Orders race candidates: passing checks first, then no result, then failing; smaller diffs first. */
export function rankCandidates<T extends { added: number; removed: number; check?: 'pass' | 'fail' | 'error' | 'running' }>(list: T[]): T[] {
  const score = (c: T): number => (c.check === 'pass' ? 0 : c.check === 'fail' || c.check === 'error' ? 2 : 1)
  return [...list].sort((a, b) => score(a) - score(b) || a.added + a.removed - (b.added + b.removed))
}
