import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as scrollback from '../src/main/scrollback.ts'

// The scrollback module writes under ~/.pod/scrollback (resolved lazily per call), so
// point HOME at a temp dir before any append/read happens.
const home = mkdtempSync(join(tmpdir(), 'pod-scrollback-'))
process.env.HOME = home
process.env.USERPROFILE = home

test('scrollback persists, caps and clears', () => {
  scrollback.clear('s1')
  scrollback.append('s1', 'hello ')
  scrollback.append('s1', 'world')
  scrollback.flush()
  assert.equal(scrollback.read('s1'), 'hello world')

  // A fresh read (cold, no in-memory buffer) comes back from disk.
  scrollback.append('s2', 'from-disk-marker')
  scrollback.flush()
  assert.ok(scrollback.read('s2').includes('from-disk-marker'))

  // seed() replaces the buffer outright (used when tmux hands us its history).
  scrollback.seed('s1', 'replaced')
  scrollback.flush()
  assert.equal(scrollback.read('s1'), 'replaced')

  // The rolling buffer is capped, keeping the most recent output.
  scrollback.clear('s3')
  scrollback.append('s3', 'x'.repeat(500_000))
  scrollback.append('s3', 'TAIL')
  scrollback.flush()
  const big = scrollback.read('s3')
  assert.ok(big.length <= 400_000)
  assert.ok(big.endsWith('TAIL'))

  // clear() removes it for good.
  scrollback.clear('s1')
  assert.equal(scrollback.read('s1'), '')
})

test('scrollback stays bounded under many appends (amortized cap)', () => {
  scrollback.clear('burst')
  // Many small appends that together far exceed the cap: read() must stay within CAP,
  // and the last bytes must survive.
  for (let i = 0; i < 20_000; i++) scrollback.append('burst', 'line-of-output-0123456789\n')
  const out = scrollback.read('burst')
  assert.ok(out.length <= 400_000, `expected <=400000, got ${out.length}`)
  assert.ok(out.endsWith('line-of-output-0123456789\n'))
  scrollback.flush()
  assert.ok(scrollback.read('burst').length <= 400_000)
  scrollback.clear('burst')
})

test.after(() => rmSync(home, { recursive: true, force: true }))
