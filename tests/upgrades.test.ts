import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildAgentCommand, shellArg } from '../src/main/lib/agentCmd.ts'
import { buildHandoffPrompt, formatPins } from '../src/main/lib/handoff.ts'
import { computeMetrics } from '../src/main/lib/metrics.ts'
import { search, replaceInFiles } from '../src/main/search.ts'
import type { AgentDefinition, AgentRun } from '../src/shared/types.ts'

const claude: AgentDefinition = { label: 'Claude Code', command: 'claude', skillInvocation: 'slash', hooks: 'claude' }
const codex: AgentDefinition = { label: 'Codex', command: 'codex', skillInvocation: 'prompt' }
const shell: AgentDefinition = { label: 'Shell', command: '', skillInvocation: 'prompt' }

test('buildAgentCommand applies model and permission posture only to Claude', () => {
  assert.equal(buildAgentCommand(claude), 'claude')
  assert.equal(buildAgentCommand(claude, { model: 'opus' }), 'claude --model opus')
  assert.equal(buildAgentCommand(claude, { permissionMode: 'plan' }), 'claude --permission-mode plan')
  assert.equal(buildAgentCommand(claude, { permissionMode: 'yolo' }), 'claude --dangerously-skip-permissions')
  // Non-Claude agents keep their command untouched.
  assert.equal(buildAgentCommand(codex, { model: 'gpt-5' }), 'codex')
  // A plain shell stays empty.
  assert.equal(buildAgentCommand(shell, { model: 'opus' }), '')
})

test('shellArg quotes values that need it', () => {
  assert.equal(shellArg('claude-opus-4-8'), 'claude-opus-4-8')
  assert.equal(shellArg('a b'), `'a b'`)
})

test('buildHandoffPrompt names the source, files and task', () => {
  const p = buildHandoffPrompt({
    from: 'Claude Code',
    files: [{ path: 'src/a.ts', status: 'M', added: 3, removed: 1 }],
    summary: 'Added a parser.',
    note: 'Write tests for it.'
  })
  assert.match(p, /picking up work from "Claude Code"/)
  assert.match(p, /src\/a\.ts/)
  assert.match(p, /Write tests for it\./)
  // No files, no note: still produces a sensible instruction.
  const empty = buildHandoffPrompt({ from: 'Codex', files: [] })
  assert.match(empty, /no committed file changes/)
  assert.match(empty, /Continue the work/)
})

test('formatPins builds a context block or empty string', () => {
  assert.equal(formatPins([]), '')
  const block = formatPins([{ id: '1', label: 'Rule', text: 'Use tabs.' }])
  assert.match(block, /### Rule/)
  assert.match(block, /Use tabs\./)
})

test('computeMetrics aggregates runs, outcomes, cost and breakdowns', () => {
  const runs: AgentRun[] = [
    { id: 'r1', sessionId: 's1', projectId: 'p', sessionTitle: 'A', cwd: '/x', before: 'b', after: 'a', startedAt: Date.parse('2026-01-01T10:00:00Z'), files: [], reviewed: true, outcome: 'committed' },
    { id: 'r2', sessionId: 's2', projectId: 'p', sessionTitle: 'B', cwd: '/x', before: 'b', after: 'a', startedAt: Date.parse('2026-01-01T12:00:00Z'), files: [], reviewed: true, outcome: 'reverted' },
    { id: 'r3', sessionId: 's1', projectId: 'p', sessionTitle: 'A', cwd: '/x', before: 'b', after: 'a', startedAt: Date.parse('2026-01-02T09:00:00Z'), files: [], reviewed: false }
  ]
  const m = computeMetrics(runs, {
    cost: (sid) => (sid === 's1' ? 0.5 : 1),
    tokens: () => ({ input: 100, output: 50 }),
    agent: (sid) => (sid === 's1' ? 'claude' : 'codex')
  })
  assert.equal(m.runs, 3)
  assert.equal(m.committed, 1)
  assert.equal(m.reverted, 1)
  assert.equal(m.costUsd, 2) // 0.5 + 1 + 0.5
  assert.equal(m.inputTokens, 300)
  assert.equal(m.byDay.length, 2)
  assert.equal(m.byDay[0].day, '2026-01-01')
  assert.equal(m.byDay[0].runs, 2)
  const claudeAgent = m.byAgent.find((a) => a.agent === 'claude')
  assert.equal(claudeAgent?.runs, 2)
})

test('search and replace across files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pod-search-'))
  try {
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'a.ts'), 'const needle = 1\nconst other = 2\n')
    writeFileSync(join(dir, 'src', 'b.ts'), 'log(needle)\n')
    writeFileSync(join(dir, 'README.md'), 'no match here\n')

    const hits = await search(dir, 'needle')
    assert.equal(hits.length, 2)
    assert.ok(hits.every((h) => h.file.includes('.ts')))

    // Case-insensitive by default.
    assert.equal((await search(dir, 'NEEDLE')).length, 2)
    // Case-sensitive finds nothing for the wrong case.
    assert.equal((await search(dir, 'NEEDLE', { caseSensitive: true })).length, 0)

    const files = [...new Set(hits.map((h) => h.file))]
    const res = await replaceInFiles(dir, 'needle', 'pin', files)
    assert.equal(res.replacements, 2)
    assert.equal(res.files, 2)
    assert.match(readFileSync(join(dir, 'src', 'a.ts'), 'utf8'), /const pin = 1/)
    assert.equal((await search(dir, 'needle')).length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('search uses git grep in a repo and still finds matches', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pod-gitsearch-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    writeFileSync(join(dir, 'tracked.ts'), 'const marker = 42\n')
    execFileSync('git', ['add', '.'], { cwd: dir })
    const hits = await search(dir, 'marker')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].file, 'tracked.ts')
    assert.equal(hits[0].line, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
