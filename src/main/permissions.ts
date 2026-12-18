import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { PermissionRules } from '@shared/types'

/**
 * Claude Code permission rules for one project, kept in .claude/settings.local.json
 * (Claude Code's per-user, not-committed settings). Other keys in the file are preserved.
 */
const fileFor = (projectPath: string): string => join(projectPath, '.claude', 'settings.local.json')

export function readPermissions(projectPath: string): PermissionRules {
  const file = fileFor(projectPath)
  if (!existsSync(file)) return { allow: [], deny: [] }
  try {
    const p = JSON.parse(readFileSync(file, 'utf8')).permissions ?? {}
    return { allow: arr(p.allow), deny: arr(p.deny) }
  } catch {
    throw new Error(`${file} is not valid JSON; fix or delete it first.`)
  }
}

export function writePermissions(projectPath: string, rules: PermissionRules): PermissionRules {
  const file = fileFor(projectPath)
  let data: Record<string, unknown> = {}
  if (existsSync(file)) {
    try {
      data = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      throw new Error(`${file} is not valid JSON; fix or delete it first.`)
    }
  }
  const clean = (l: string[]): string[] => [...new Set(l.map((x) => x.trim()).filter(Boolean))]
  const perms = (data.permissions as Record<string, unknown>) ?? {}
  data.permissions = { ...perms, allow: clean(rules.allow), deny: clean(rules.deny) }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
  return readPermissions(projectPath)
}

function arr(x: unknown): string[] {
  return Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []
}

/** Ready-made rules shown in the UI. */
export const PERMISSION_PRESETS: { label: string; rules: string[] }[] = [
  { label: 'Run tests and lint (npm)', rules: ['Bash(npm test:*)', 'Bash(npm run lint:*)', 'Bash(npm run typecheck:*)'] },
  { label: 'Read-only git commands', rules: ['Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)'] },
  { label: 'Commit (not push)', rules: ['Bash(git add:*)', 'Bash(git commit:*)'] },
  { label: 'Edit files in the project', rules: ['Edit', 'Write'] },
  { label: 'Python tests', rules: ['Bash(pytest:*)', 'Bash(python -m pytest:*)'] },
  { label: '.NET build and test', rules: ['Bash(dotnet build:*)', 'Bash(dotnet test:*)'] }
]
