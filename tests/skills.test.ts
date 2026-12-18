import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFrontmatter } from '../src/main/lib/frontmatter'
import {
  mergeShortcuts,
  mergeSkills,
  renderShortcut,
  scanCommandDir,
  scanSkillDir,
  shortcutsFromSkills
} from '../src/main/lib/skills'
import { isInside, repoNameFromUrl } from '../src/main/lib/paths'
import type { AgentDefinition, Shortcut } from '../src/shared/types'

const claude: AgentDefinition = { label: 'Claude Code', command: 'claude', skillInvocation: 'slash' }
const codex: AgentDefinition = { label: 'Codex', command: 'codex', skillInvocation: 'prompt' }

test('frontmatter: quoted, unquoted, CRLF, missing', () => {
  assert.deepEqual(parseFrontmatter('---\r\nname: "a-b"\r\ndescription: Does x: y\r\n---\r\nbody'), {
    name: 'a-b',
    description: 'Does x: y'
  })
  assert.deepEqual(parseFrontmatter('no frontmatter'), {})
  assert.equal(parseFrontmatter('---\nname: \'q\'\n---\n').name, 'q')
})

test('scanSkillDir reads SKILL.md folders and ignores junk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pod-'))
  mkdirSync(join(dir, 'good'))
  writeFileSync(join(dir, 'good', 'SKILL.md'), '---\nname: good\ndescription: ok\n---\n')
  mkdirSync(join(dir, 'noskill'))
  mkdirSync(join(dir, 'bad'))
  writeFileSync(join(dir, 'bad', 'SKILL.md'), '---\nname: "rm -rf /"\n---\n')
  writeFileSync(join(dir, 'file.txt'), 'x')
  const skills = scanSkillDir(dir, 'user')
  assert.deepEqual(skills.map((s) => s.name), ['good'])
  assert.deepEqual(scanSkillDir(join(dir, 'missing'), 'user'), [])
})

test('scanCommandDir reads .md commands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pod-'))
  writeFileSync(join(dir, 'deploy.md'), '---\ndescription: Deploy\n---\nDo it')
  writeFileSync(join(dir, 'notes.txt'), 'x')
  assert.deepEqual(scanCommandDir(dir).map((s) => [s.name, s.description]), [['deploy', 'Deploy']])
})

test('mergeSkills: later lists win', () => {
  const a = { name: 'x', description: 'bundled', source: 'bundled' as const, file: 'a' }
  const b = { name: 'x', description: 'project', source: 'project' as const, file: 'b' }
  assert.equal(mergeSkills([a], [b])[0].description, 'project')
})

test('renderShortcut: slash skill with preset and user args', () => {
  const s: Shortcut = { id: 'w', label: 'w', category: 'c', kind: 'skill', value: 'aidd', presetArgs: 'work-issue' }
  assert.equal(renderShortcut(s, claude, 'ADO-42', []), '/aidd work-issue ADO-42')
  assert.equal(renderShortcut(s, claude, '', []), '/aidd work-issue')
})

test('renderShortcut: prompt-style agents get a pointer to SKILL.md', () => {
  const s: Shortcut = { id: 's', label: 's', category: 'c', kind: 'skill', value: 'ship' }
  const line = renderShortcut(s, codex, 'quick fix', [
    { name: 'ship', description: '', source: 'user', file: '/home/u/.claude/skills/ship/SKILL.md' }
  ])
  assert.match(line, /Use the "ship" skill \(instructions in \/home\/u\/\.claude\/skills\/ship\/SKILL\.md\)/)
  assert.match(line, /Input: quick fix$/)
})

test('renderShortcut: {{args}} substitution and newlines flattened', () => {
  const s: Shortcut = { id: 'p', label: 'p', category: 'c', kind: 'prompt', value: 'Plan: {{args}}. Wait.' }
  assert.equal(renderShortcut(s, claude, 'a\nb\r\nc', []), 'Plan: a b c. Wait.')
  const multi: Shortcut = { id: 'm', label: 'm', category: 'c', kind: 'prompt', value: 'line1\nline2' }
  assert.equal(renderShortcut(multi, claude, '', []), 'line1 line2')
})

test('shortcutsFromSkills skips skills that already have a shortcut', () => {
  const handMade: Shortcut[] = [{ id: 'ship', label: 'Ship', category: 'R', kind: 'skill', value: 'ship' }]
  const auto = shortcutsFromSkills(
    [
      { name: 'ship', description: '', source: 'user', file: '' },
      { name: 'mine', description: 'd', source: 'project', file: '' }
    ],
    handMade
  )
  assert.deepEqual(auto.map((s) => [s.id, s.category]), [['skill:mine', 'Project skills']])
  assert.equal(mergeShortcuts(handMade, [{ ...handMade[0], label: 'Override' }])[0].label, 'Override')
})

test('isInside guards project roots', () => {
  assert.ok(isInside('/a/b', '/a/b'))
  assert.ok(isInside('/a/b', '/a/b/c/d.txt'))
  assert.ok(!isInside('/a/b', '/a/bc'))
  assert.ok(!isInside('/a/b', '/a/b/../c'))
})

test('repoNameFromUrl', () => {
  assert.equal(repoNameFromUrl('https://github.com/stablyai/orca.git'), 'orca')
  assert.equal(repoNameFromUrl('git@github.com:me/my-repo.git'), 'my-repo')
  assert.equal(repoNameFromUrl('https://dev.azure.com/org/proj/_git/Repo.Name'), 'Repo.Name')
  assert.equal(repoNameFromUrl('https://github.com/me/repo/'), 'repo')
  assert.equal(repoNameFromUrl('--upload-pack=evil'), null)
  assert.equal(repoNameFromUrl('not a url'), null)
})

test('bundled resources are consistent', () => {
  const root = join(import.meta.dirname, '..', 'resources')
  const skills = scanSkillDir(join(root, 'skills'), 'bundled')
  const folders = readdirSync(join(root, 'skills'))
  // Folder name must equal skill name, because install copies by folder.
  for (const s of skills) assert.ok(folders.includes(s.name), `folder for ${s.name}`)
  assert.equal(skills.length, folders.length)
  const { shortcuts } = JSON.parse(readFileSync(join(root, 'shortcuts.default.json'), 'utf8')) as {
    shortcuts: Shortcut[]
  }
  const ids = new Set<string>()
  for (const s of shortcuts) {
    assert.ok(!ids.has(s.id), `duplicate id ${s.id}`)
    ids.add(s.id)
    if (s.kind === 'skill') assert.ok(skills.some((k) => k.name === s.value), `skill ${s.value} is bundled`)
  }
})
