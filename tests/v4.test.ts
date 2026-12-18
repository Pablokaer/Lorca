import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prePushHook, scanDiff } from '../src/main/lib/secrets'
import { detectCheckCommand, rankCandidates } from '../src/main/lib/checks'
import { budgetLevel } from '../src/main/lib/budget'
import { isDue, nextRun } from '../src/main/lib/schedule'
import { containerCommand } from '../src/main/lib/container'
import { readPermissions, writePermissions } from '../src/main/permissions'
import { ChecksRunner } from '../src/main/checksRunner'
import { translateForTest } from '../src/renderer/src/i18n'
import type { Schedule } from '../src/shared/types'

// Test fixtures are built at runtime so this file never contains a real-looking secret.
const FAKE_AWS = 'AKIA' + 'ABCDEFGHIJKLMNOP'
const FAKE_GH = 'ghp_' + 'a'.repeat(36)

test('secret scan: strong patterns in added lines, with file and line', () => {
  const diff = [
    'diff --git a/config.ts b/config.ts',
    '--- a/config.ts',
    '+++ b/config.ts',
    '@@ -1,2 +1,4 @@',
    ' export const a = 1',
    `+const key = "${FAKE_AWS}"`,
    `-const old = "${FAKE_GH}"`,
    '+const password = "hunter2hunter2hunter2"',
    ' end'
  ].join('\n')
  const f = scanDiff(diff)
  assert.deepEqual(
    f.map((x) => [x.rule, x.file, x.line, x.strong]),
    [
      ['AWS access key', 'config.ts', 2, true],
      ['Possible password or key', 'config.ts', 3, false]
    ]
  )
  assert.ok(!f[0].preview.includes('EFGHIJ'), 'preview is masked')
})

test('pre-push hook blocks a real push that adds a secret, and can be bypassed', { skip: process.platform === 'win32' }, () => {
  let ident = ''
  try {
    ident = execFileSync('git', ['config', 'user.email'], { encoding: 'utf8' }).trim()
  } catch {
    /* none */
  }
  if (!ident) return
  const root = mkdtempSync(join(tmpdir(), 'pod-hook-'))
  const remote = join(root, 'remote.git')
  const repo = join(root, 'repo')
  const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git(root, 'init', '-q', '--bare', '-b', 'main', remote)
  git(root, 'init', '-q', '-b', 'main', repo)
  writeFileSync(join(repo, 'a.txt'), 'hello\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'init')
  git(repo, 'remote', 'add', 'origin', remote)
  const hook = join(repo, '.git', 'hooks', 'pre-push')
  writeFileSync(hook, prePushHook())
  chmodSync(hook, 0o755)
  git(repo, 'push', '-q', '-u', 'origin', 'main') // clean push passes
  writeFileSync(join(repo, 'b.txt'), `token=${FAKE_GH}\n`)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'oops')
  const blocked = spawnSync('git', ['push', '-q'], { cwd: repo, encoding: 'utf8' })
  assert.notEqual(blocked.status, 0)
  assert.match(blocked.stderr, /Lorca secret check/)
  const forced = spawnSync('git', ['push', '-q'], { cwd: repo, encoding: 'utf8', env: { ...process.env, POD_SKIP_SECRET_CHECK: '1' } })
  assert.equal(forced.status, 0, forced.stderr)
})

test('check command detection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pod-chk-'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .', test: 'vitest run' } }))
  assert.equal(detectCheckCommand(dir), 'npm run lint && npm test')
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }))
  assert.equal(detectCheckCommand(dir), null)
  const py = mkdtempSync(join(tmpdir(), 'pod-chk-'))
  writeFileSync(join(py, 'pyproject.toml'), '')
  mkdirSync(join(py, 'tests'))
  assert.equal(detectCheckCommand(py), 'python -m pytest -q')
})

test('race ranking: passing checks first, then smaller diffs', () => {
  const r = rankCandidates([
    { id: 'a', added: 5, removed: 0, check: 'fail' as const },
    { id: 'b', added: 50, removed: 10, check: 'pass' as const },
    { id: 'c', added: 3, removed: 1 },
    { id: 'd', added: 9, removed: 0, check: 'pass' as const }
  ])
  assert.deepEqual(r.map((x) => x.id), ['d', 'b', 'c', 'a'])
})

test('budget levels', () => {
  assert.equal(budgetLevel(1, 0), 'ok')
  assert.equal(budgetLevel(7.9, 10), 'ok')
  assert.equal(budgetLevel(8, 10), 'warn')
  assert.equal(budgetLevel(10, 10), 'over')
  assert.equal(budgetLevel(undefined, 10), 'ok')
})

test('schedules fire once per slot, only on chosen days, within 5 minutes', () => {
  const s: Schedule = { id: 's', projectId: 'p', label: 'x', time: '02:00', days: [1], shortcutId: 'ship', agent: 'claude', worktree: false, enabled: true }
  const monday = new Date(2026, 11, 14, 2, 1) // Monday 14 Dec 2026, 02:01
  assert.equal(isDue(s, monday), true)
  assert.equal(isDue({ ...s, lastRun: new Date(2026, 11, 14, 2, 0, 30).getTime() }, monday), false)
  assert.equal(isDue(s, new Date(2026, 11, 14, 2, 7)), false)
  assert.equal(isDue(s, new Date(2026, 11, 15, 2, 1)), false) // Tuesday
  assert.equal(isDue({ ...s, enabled: false }, monday), false)
  assert.equal(nextRun(s, monday)?.getDate(), 21)
})

test('container command mounts the project at the same path and passes the session id', () => {
  const cmd = containerCommand({
    docker: 'docker',
    image: 'team/agents:1',
    sessionId: '123e4567-e89b-12d3-a456-426614174000',
    cwd: '/home/u/.pod/worktrees/x/pod-a',
    repo: '/home/u/src/x',
    home: '/home/u',
    files: ['/home/u/.config/Pod/claude-hooks.json'],
    command: 'claude --settings "/home/u/.config/Pod/claude-hooks.json"',
    linux: true
  })
  assert.match(cmd, /^docker run --rm -it --name pod-123e4567 /)
  assert.match(cmd, /-v '\/home\/u\/src\/x:\/home\/u\/src\/x'/)
  assert.match(cmd, /-w '\/home\/u\/.pod\/worktrees\/x\/pod-a'/)
  assert.match(cmd, /--network host/)
  assert.match(cmd, /'team\/agents:1' claude --settings/)
})

test('permissions file: keeps other settings, dedupes rules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pod-perm-'))
  mkdirSync(join(dir, '.claude'))
  writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify({ model: 'x', permissions: { allow: ['Read'], ask: ['Bash(rm:*)'] } }))
  assert.deepEqual(readPermissions(dir), { allow: ['Read'], deny: [] })
  writePermissions(dir, { allow: ['Read', 'Bash(npm test:*)', 'Read', ' '], deny: ['Bash(git push:*)'] })
  const saved = JSON.parse(readFileSync(join(dir, '.claude', 'settings.local.json'), 'utf8'))
  assert.equal(saved.model, 'x')
  assert.deepEqual(saved.permissions, { ask: ['Bash(rm:*)'], allow: ['Read', 'Bash(npm test:*)'], deny: ['Bash(git push:*)'] })
})

test('checks runner reports pass and fail with output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pod-run-'))
  const seen: string[] = []
  const r = new ChecksRunner((x) => seen.push(x.state))
  const ok = await r.run('s1', dir, 'echo all good')
  assert.equal(ok.state, 'pass')
  assert.match(ok.output, /all good/)
  const bad = await r.run('s2', dir, 'echo broken 1>&2 && exit 3')
  assert.equal(bad.state, 'fail')
  assert.match(bad.output, /broken/)
  assert.deepEqual(seen, ['running', 'pass', 'running', 'fail'])
})

test('Portuguese UI strings and patterns', () => {
  assert.equal(translateForTest('New agent'), 'Novo agente')
  assert.equal(translateForTest('  Settings '), '  Configurações ')
  assert.equal(translateForTest('Start 3 agents'), 'Iniciar 3 agentes')
  assert.equal(translateForTest('Commit 2 staged'), 'Commitar 2 no stage')
  assert.equal(translateForTest('src/main/index.ts'), null)
})
