import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { AgentDefinition, Shortcut, SkillInfo, SkillSource } from '@shared/types'
import { parseFrontmatter } from './frontmatter'

/** Skill names Claude Code accepts as slash commands. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/

/** Reads every <dir>/<skill>/SKILL.md under `dir`. */
export function scanSkillDir(dir: string, source: SkillSource): SkillInfo[] {
  if (!existsSync(dir)) return []
  const skills: SkillInfo[] = []
  for (const entry of safeReaddir(dir)) {
    const file = join(dir, entry, 'SKILL.md')
    if (!isFile(file)) continue
    const meta = parseFrontmatter(readFileSync(file, 'utf8'))
    const name = meta.name || entry
    if (!SAFE_NAME.test(name)) continue
    skills.push({ name, description: meta.description ?? '', source, file })
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}

/** Reads <dir>/*.md slash commands (the older .claude/commands format). */
export function scanCommandDir(dir: string): SkillInfo[] {
  if (!existsSync(dir)) return []
  const out: SkillInfo[] = []
  for (const entry of safeReaddir(dir)) {
    if (!entry.endsWith('.md')) continue
    const file = join(dir, entry)
    if (!isFile(file)) continue
    const name = basename(entry, '.md')
    if (!SAFE_NAME.test(name)) continue
    const meta = parseFrontmatter(readFileSync(file, 'utf8'))
    out.push({ name, description: meta.description ?? '', source: 'command', file })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Merges skill lists. Later lists win on name clashes, so pass them in order
 * bundled → user → project (project overrides user overrides bundled).
 */
export function mergeSkills(...lists: SkillInfo[][]): SkillInfo[] {
  const byName = new Map<string, SkillInfo>()
  for (const list of lists) for (const s of list) byName.set(s.name, s)
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Shortcuts generated for every discovered skill that has no hand-made shortcut. */
export function shortcutsFromSkills(skills: SkillInfo[], existing: Shortcut[]): Shortcut[] {
  const covered = new Set(existing.filter((s) => s.kind === 'skill').map((s) => s.value))
  return skills
    .filter((s) => !covered.has(s.name))
    .map((s) => ({
      id: `skill:${s.name}`,
      label: `/${s.name}`,
      description: s.description,
      category:
        s.source === 'project'
          ? 'Project skills'
          : s.source === 'command'
            ? 'Commands'
            : s.source === 'bundled'
              ? 'Bundled (not installed)'
              : 'Your skills',
      kind: 'skill' as const,
      value: s.name,
      argsPrompt: 'Arguments (optional)'
    }))
}

/** Later lists override earlier ones by shortcut id. */
export function mergeShortcuts(...lists: Shortcut[][]): Shortcut[] {
  const byId = new Map<string, Shortcut>()
  for (const list of lists) for (const s of list) byId.set(s.id, s)
  return [...byId.values()]
}

/**
 * Turns a shortcut into the single line of text to type into the terminal.
 * Newlines are flattened, because a newline would submit early in agent TUIs.
 */
export function renderShortcut(
  shortcut: Shortcut,
  agent: AgentDefinition,
  args: string,
  skills: SkillInfo[]
): string {
  const userArgs = args.replace(/[\r\n]+/g, ' ').trim()
  const cleanArgs =
    shortcut.kind === 'skill' && shortcut.presetArgs
      ? `${shortcut.presetArgs.trim()} ${userArgs}`.trim()
      : userArgs
  const fill = (s: string): string =>
    s.includes('{{args}}') ? s.split('{{args}}').join(cleanArgs) : cleanArgs ? `${s} ${cleanArgs}` : s

  let text: string
  if (shortcut.kind === 'skill') {
    const name = shortcut.value
    if (agent.skillInvocation === 'slash') {
      text = fill(`/${name}`)
    } else {
      const skill = skills.find((s) => s.name === name)
      const where = skill ? ` (instructions in ${skill.file})` : ''
      text = `Use the "${name}" skill${where} and follow it step by step.${cleanArgs ? ` Input: ${cleanArgs}` : ''}`
    }
  } else {
    text = fill(shortcut.value)
  }
  return text.replace(/[\r\n]+/g, ' ').trim()
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}
