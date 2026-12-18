import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runFiles, snapshotTree } from '../src/main/runs'
import { parseUnifiedDiff, sideBySide } from '../src/shared/diff'

const hasIdentity = (() => {
  try {
    return execFileSync('git', ['config', 'user.email'], { encoding: 'utf8' }).trim().length > 0
  } catch {
    return false
  }
})()

test('snapshots capture edits, new and deleted files without touching the real index', { skip: !hasIdentity && 'no git identity' }, async () => {
  const repo = mkdtempSync(join(tmpdir(), 'pod-snap-'))
  const git = (...a: string[]): string => execFileSync('git', a, { cwd: repo, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
  writeFileSync(join(repo, 'gone.txt'), 'bye\n')
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n')
  git('add', '-A')
  git('commit', '-qm', 'init')
  writeFileSync(join(repo, 'staged.txt'), 'user work\n')
  git('add', 'staged.txt')
  const statusBefore = git('status', '--porcelain')

  const before = await snapshotTree(repo)
  // The "agent" works:
  writeFileSync(join(repo, 'a.txt'), 'one\nTWO\nthree\n')
  writeFileSync(join(repo, 'new.ts'), 'export const x = 1\n')
  rmSync(join(repo, 'gone.txt'))
  execFileSync('mkdir', ['-p', join(repo, 'node_modules', 'pkg')])
  writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'ignored\n')
  const after = await snapshotTree(repo)

  assert.notEqual(before, after)
  assert.equal(await snapshotTree(repo), after, 'same files give the same tree')
  const files = await runFiles(repo, before, after)
  assert.deepEqual(
    files.map((f) => [f.path, f.status, f.added, f.removed]).sort(),
    [
      ['a.txt', 'M', 2, 1],
      ['gone.txt', 'D', 0, 1],
      ['new.ts', 'A', 1, 0]
    ]
  )
  // The user's real index (what they staged) is unchanged by snapshots.
  assert.equal(git('diff', '--cached', '--name-only').trim(), 'staged.txt')
  assert.ok(statusBefore.includes('A  staged.txt'))
  const d = parseUnifiedDiff(git('diff', before, after, '--', 'a.txt'))
  assert.ok(d.some((l) => l.kind === 'add' && l.text === 'TWO'))
  assert.ok(existsSync(join(repo, 'node_modules', 'pkg', 'index.js')))
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'one\nTWO\nthree\n')
})

test('side-by-side pairs removed and added lines', () => {
  const lines = parseUnifiedDiff(
    ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,4 +1,4 @@', ' keep', '-old1', '-old2', '+new1', ' tail', '+extra'].join('\n')
  )
  const rows = sideBySide(lines)
  assert.deepEqual(
    rows.map((r) => [r.kind, r.left?.text ?? null, r.right?.text ?? null]),
    [
      ['hunk', null, null],
      ['ctx', 'keep', 'keep'],
      ['change', 'old1', 'new1'],
      ['change', 'old2', null],
      ['ctx', 'tail', 'tail'],
      ['change', null, 'extra']
    ]
  )
})
