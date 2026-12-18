import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as G from '../src/main/git'
import { parseStatus, parseWorktreeList, slugify } from '../src/main/lib/gitParse'
import { parseUnifiedDiff } from '../src/shared/diff'

// These tests use real git and the git identity already configured on the machine.
const hasIdentity = (() => {
  try {
    return execFileSync('git', ['config', 'user.email'], { encoding: 'utf8' }).trim().length > 0
  } catch {
    return false
  }
})()

let repo = ''
let remote = ''
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' })

before(() => {
  if (!hasIdentity) return
  const root = mkdtempSync(join(tmpdir(), 'pod-git-'))
  remote = join(root, 'remote.git')
  repo = join(root, 'repo')
  sh(root, 'init', '-q', '--bare', '-b', 'main', remote)
  sh(root, 'init', '-q', '-b', 'main', repo)
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n')
  sh(repo, 'add', '-A')
  sh(repo, 'commit', '-q', '-m', 'init')
  sh(repo, 'remote', 'add', 'origin', remote)
})

test('parseStatus: branch line, ahead/behind, renames, untracked', () => {
  const out = '## main...origin/main [ahead 2, behind 1]\0 M a.txt\0R  new.txt\0old.txt\0?? b/\0A  c.txt\0'
  const st = parseStatus(out)
  assert.equal(st.branch, 'main')
  assert.equal(st.upstream, 'origin/main')
  assert.equal(st.ahead, 2)
  assert.equal(st.behind, 1)
  assert.deepEqual(
    st.files.map((f) => [f.path, f.staged, f.unstaged, f.untracked, f.from]),
    [
      ['a.txt', false, true, false, undefined],
      ['new.txt', true, false, false, 'old.txt'],
      ['b/', false, true, true, undefined],
      ['c.txt', true, false, false, undefined]
    ]
  )
  assert.equal(parseStatus('## No commits yet on main\0').branch, 'main')
})

test('parseWorktreeList', () => {
  const list = parseWorktreeList(
    'worktree /r\nHEAD abc\nbranch refs/heads/main\n\nworktree /w/x\nHEAD def\nbranch refs/heads/pod/x\n\nworktree /w/d\nHEAD 123\ndetached\n'
  )
  assert.deepEqual(
    list.map((w) => [w.path, w.branch, w.detached]),
    [
      ['/r', 'main', false],
      ['/w/x', 'pod/x', false],
      ['/w/d', undefined, true]
    ]
  )
})

test('slugify', () => {
  assert.equal(slugify('Fix Login Ção!!'), 'fix-login-cao')
  assert.equal(slugify('***'), 'work')
})

test('parseUnifiedDiff numbers lines', () => {
  const lines = parseUnifiedDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n')
  assert.deepEqual(
    lines.map((l) => [l.kind, l.oldNo, l.newNo, l.text]),
    [
      ['meta', undefined, undefined, 'diff --git a/x b/x'],
      ['meta', undefined, undefined, '--- a/x'],
      ['meta', undefined, undefined, '+++ b/x'],
      ['hunk', undefined, undefined, '@@ -1,2 +1,2 @@'],
      ['ctx', 1, 1, 'one'],
      ['del', 2, undefined, 'two'],
      ['add', undefined, 2, 'TWO']
    ]
  )
})

test('status, diff, stage, unstage, discard, commit, push', { skip: !hasIdentity && 'no git identity configured' }, async () => {
  writeFileSync(join(repo, 'a.txt'), 'one\nTWO\nthree\n')
  writeFileSync(join(repo, 'new.txt'), 'hello\n')
  let st = await G.status(repo)
  assert.equal(st.isRepo, true)
  assert.equal(st.branch, 'main')
  assert.deepEqual(st.files.map((f) => f.path).sort(), ['a.txt', 'new.txt'])

  const d = parseUnifiedDiff(await G.diffFile(repo, 'a.txt', { staged: false, untracked: false }))
  assert.ok(d.some((l) => l.kind === 'add' && l.text === 'TWO'))
  const nd = parseUnifiedDiff(await G.diffFile(repo, 'new.txt', { staged: false, untracked: true }))
  assert.deepEqual(nd.filter((l) => l.kind === 'add').map((l) => l.text), ['hello'])

  await G.stage(repo, ['a.txt'])
  st = await G.status(repo)
  assert.equal(st.files.find((f) => f.path === 'a.txt')?.staged, true)
  await G.unstage(repo, ['a.txt'])
  st = await G.status(repo)
  assert.equal(st.files.find((f) => f.path === 'a.txt')?.staged, false)

  await G.discard(repo, [{ path: 'new.txt', untracked: true }])
  assert.equal(existsSync(join(repo, 'new.txt')), false)
  await assert.rejects(G.discard(repo, [{ path: '../escape', untracked: true }]), /Refusing/)

  await assert.rejects(G.commit(repo, '  '), /commit message/)
  await G.stage(repo, ['a.txt'])
  const summary = await G.commit(repo, 'feat: capitalise two')
  assert.match(summary, /feat: capitalise two/)
  // Pod must not add trailers or change the author.
  const body = sh(repo, 'log', '-1', '--format=%B%n%an <%ae>')
  assert.ok(!/Co-Authored-By|Signed-off-by|Generated/i.test(body))
  assert.ok(body.includes(sh(repo, 'config', 'user.email').trim()))

  const pushed = await G.push(repo) // no upstream yet: push -u origin HEAD
  assert.ok(pushed.length > 0)
  st = await G.status(repo)
  assert.equal(st.upstream, 'origin/main')
  assert.equal(st.ahead, 0)
})

test('worktrees: add, list, commitsAhead, remove', { skip: !hasIdentity && 'no git identity configured' }, async () => {
  const parent = mkdtempSync(join(tmpdir(), 'pod-wt-'))
  const wt = await G.addWorktree(repo, parent, 'fix-login')
  assert.equal(wt.branch, 'pod/fix-login')
  assert.equal(wt.base, 'main')
  assert.ok(existsSync(join(wt.path, 'a.txt')))
  const again = await G.addWorktree(repo, parent, 'fix-login')
  assert.equal(again.branch, 'pod/fix-login-2')

  const list = await G.listWorktrees(repo)
  assert.equal(list.length, 3)

  writeFileSync(join(wt.path, 'w.txt'), 'x\n')
  await G.stage(wt.path, ['w.txt'])
  await G.commit(wt.path, 'feat: worktree work')
  assert.equal((await G.commitsAhead(wt.path, 'main')).length, 1)

  writeFileSync(join(again.path, 'dirty.txt'), 'x\n')
  await assert.rejects(G.removeWorktree(repo, again.path, false))
  await G.removeWorktree(repo, again.path, true)
  await G.removeWorktree(repo, wt.path, false)
  assert.equal((await G.listWorktrees(repo)).length, 1)
  // The branch and its commit survive the worktree.
  assert.match(sh(repo, 'log', '--oneline', 'pod/fix-login', '-1'), /worktree work/)
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'one\nTWO\nthree\n')
})

test('cloneRepo rejects bad URLs and existing folders', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'pod-clone-'))
  await assert.rejects(G.cloneRepo('--upload-pack=touch /tmp/x', parent, () => {}), /git URL/)
  if (hasIdentity) {
    const target = await G.cloneRepo(pathToFileURL(remote).href, parent, () => {})
    assert.ok(existsSync(join(target, 'a.txt')))
    await assert.rejects(G.cloneRepo(pathToFileURL(remote).href, parent, () => {}), /already exists/)
  }
})
