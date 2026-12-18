import { app } from 'electron'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { InstallResult, Shortcut, SkillInfo } from '@shared/types'
import {
  mergeShortcuts,
  mergeSkills,
  scanCommandDir,
  scanSkillDir,
  shortcutsFromSkills
} from './lib/skills'

export function resourcesDir(): string {
  // Fall back to the repo's resources when Electron's app is unavailable (e.g. unit tests).
  try {
    return app.isPackaged ? join(process.resourcesPath, 'resources') : join(app.getAppPath(), 'resources')
  } catch {
    return join(process.cwd(), 'resources')
  }
}

const bundledSkillsDir = (): string => join(resourcesDir(), 'skills')
const userSkillsDir = (): string => join(homedir(), '.claude', 'skills')
const userCommandsDir = (): string => join(homedir(), '.claude', 'commands')
const userShortcutsFile = (): string => join(homedir(), '.pod', 'shortcuts.json')

export function listSkills(projectPath?: string, trusted = true): SkillInfo[] {
  // A repo's own skills/commands run only after the user trusts the project.
  const proj = trusted ? projectPath : undefined
  const user = scanSkillDir(userSkillsDir(), 'user')
  const userNames = new Set(user.map((s) => s.name))
  const bundled = scanSkillDir(bundledSkillsDir(), 'bundled').map((s) => ({
    ...s,
    installed: userNames.has(s.name)
  }))
  // Bundled skills that are already installed are shown once, as the user's copy.
  const notInstalled = bundled.filter((s) => !s.installed)
  return mergeSkills(
    notInstalled,
    scanCommandDir(userCommandsDir()),
    user,
    proj ? scanCommandDir(join(proj, '.claude', 'commands')) : [],
    proj ? scanSkillDir(join(proj, '.claude', 'skills'), 'project') : []
  )
}

export function listBundledSkills(): SkillInfo[] {
  const userNames = new Set(scanSkillDir(userSkillsDir(), 'user').map((s) => s.name))
  return scanSkillDir(bundledSkillsDir(), 'bundled').map((s) => ({
    ...s,
    installed: userNames.has(s.name)
  }))
}

function readShortcutFile(file: string): Shortcut[] {
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const list = Array.isArray(parsed) ? parsed : parsed.shortcuts
    return Array.isArray(list) ? list.filter(isShortcut) : []
  } catch {
    return []
  }
}

function isShortcut(x: unknown): x is Shortcut {
  const s = x as Shortcut
  return (
    !!s &&
    typeof s.id === 'string' &&
    typeof s.label === 'string' &&
    (typeof s.value === 'string' || s.kind === 'chain') &&
    ['skill', 'prompt', 'shell', 'chain'].includes(s.kind) &&
    (s.kind !== 'chain' || (Array.isArray(s.steps) && s.steps.every((x) => typeof x === 'string')))
  )
}

/** Built-in shortcuts, then ~/.pod/shortcuts.json, then <project>/.pod/shortcuts.json, then one per skill. */
export function listShortcuts(projectPath?: string, trusted = true): Shortcut[] {
  const proj = trusted ? projectPath : undefined
  const handMade = mergeShortcuts(
    readShortcutFile(join(resourcesDir(), 'shortcuts.default.json')),
    readShortcutFile(userShortcutsFile()),
    proj ? readShortcutFile(join(proj, '.pod', 'shortcuts.json')) : []
  )
  return [...handMade, ...shortcutsFromSkills(listSkills(projectPath, trusted), handMade)]
}

export function userShortcutsPath(): string {
  return userShortcutsFile()
}

/** Copies bundled skills into ~/.claude/skills. Existing skills are kept unless `overwrite`. */
export function installBundledSkills(names: string[] | 'all', overwrite = false): InstallResult {
  const target = userSkillsDir()
  mkdirSync(target, { recursive: true })
  const source = bundledSkillsDir()
  const available = readdirSync(source).filter((n) => existsSync(join(source, n, 'SKILL.md')))
  const wanted = names === 'all' ? available : available.filter((n) => names.includes(n))
  const installed: string[] = []
  const skipped: string[] = []
  for (const name of wanted) {
    const dest = join(target, name)
    if (existsSync(dest) && !overwrite) {
      skipped.push(name)
      continue
    }
    cpSync(join(source, name), dest, { recursive: true, force: true })
    installed.push(name)
  }
  return { installed, skipped, target }
}

export interface NewSkill {
  name: string
  description: string
  body: string
  /** user: ~/.claude/skills, project: <project>/.claude/skills */
  scope: 'user' | 'project'
  projectPath?: string
  shortcut?: { label: string; category: string; argsPrompt?: string }
  overwrite?: boolean
}

/** Writes a new SKILL.md (and optionally a shortcut for it). Returns the file written. */
export function createSkill(n: NewSkill): string {
  const name = n.name.trim()
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name))
    throw new Error('Use lowercase letters, digits and dashes for the skill name (max 64).')
  const description = n.description.replace(/\s+/g, ' ').trim()
  if (description.length < 10) throw new Error('Write a description of at least a few words: it decides when the skill is used.')
  if (n.scope === 'project' && !n.projectPath) throw new Error('Pick a project for a project skill.')
  const root = n.scope === 'user' ? userSkillsDir() : join(n.projectPath!, '.claude', 'skills')
  const dir = join(root, name)
  const file = join(dir, 'SKILL.md')
  if (existsSync(file) && !n.overwrite) throw new Error(`A skill named "${name}" already exists there.`)
  mkdirSync(dir, { recursive: true })
  const yamlDesc = JSON.stringify(description)
  writeFileSync(file, `---\nname: ${name}\ndescription: ${yamlDesc}\n---\n\n${n.body.trim()}\n`)
  if (n.shortcut?.label.trim()) {
    const scFile = n.scope === 'user' ? userShortcutsFile() : join(n.projectPath!, '.pod', 'shortcuts.json')
    const existing = readShortcutFile(scFile).filter((s) => s.id !== `custom-${name}`)
    existing.push({
      id: `custom-${name}`,
      label: n.shortcut.label.trim(),
      category: n.shortcut.category.trim() || 'Mine',
      description,
      kind: 'skill',
      value: name,
      ...(n.shortcut.argsPrompt?.trim() ? { argsPrompt: n.shortcut.argsPrompt.trim() } : {})
    })
    mkdirSync(dirname(scFile), { recursive: true })
    writeFileSync(scFile, JSON.stringify({ shortcuts: existing }, null, 2))
  }
  return file
}
