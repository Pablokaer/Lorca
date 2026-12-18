import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fuzzyScore, fuzzyFilter } from '../src/shared/fuzzy.ts'
import { buildRunReport } from '../src/main/lib/report.ts'
import { slackPayload, discordPayload, isSlackWebhook, isDiscordWebhook } from '../src/main/lib/webhook.ts'
import type { AgentRun } from '../src/shared/types.ts'

test('fuzzyScore matches subsequences and ranks boundaries/consecutive higher', () => {
  assert.ok(fuzzyScore('idx', 'src/main/index.ts') > 0)
  assert.equal(fuzzyScore('xyz', 'abc'), 0) // no match
  // Consecutive, boundary-aligned match scores higher than scattered.
  assert.ok(fuzzyScore('index', 'src/index.ts') > fuzzyScore('index', 'i_n_d_e_x_long_name'))
})

test('fuzzyFilter returns best matches, drops non-matches', () => {
  const files = ['src/main/index.ts', 'src/renderer/store.ts', 'README.md', 'src/main/pty.ts']
  const hits = fuzzyFilter('index', files, (f) => f)
  assert.equal(hits[0], 'src/main/index.ts')
  assert.ok(!hits.includes('README.md'))
  // Empty query returns everything (capped).
  assert.equal(fuzzyFilter('', files, (f) => f).length, 4)
})

test('buildRunReport renders summary, files and timeline as Markdown', () => {
  const run: AgentRun = {
    id: 'r1',
    sessionId: 's1',
    projectId: 'p',
    sessionTitle: 'Claude',
    cwd: '/repo',
    before: 'b',
    after: 'a',
    startedAt: Date.parse('2026-02-01T10:00:00Z'),
    prompt: 'Add a parser',
    files: [{ path: 'src/a.ts', status: 'M', added: 5, removed: 2 }],
    reviewed: true,
    outcome: 'committed',
    events: [{ at: Date.parse('2026-02-01T10:00:05Z'), tool: 'Edit', detail: 'src/a.ts' }]
  }
  const md = buildRunReport(run, { project: 'Demo' })
  assert.match(md, /# Run report — Claude/)
  assert.match(md, /\*\*Project:\*\* Demo/)
  assert.match(md, /src\/a\.ts \(\+5\/-2\)/)
  assert.match(md, /Add a parser/)
  assert.match(md, /\*\*Edit\*\* — src\/a\.ts/)
})

test('buildRunReport neutralizes code fences in the prompt', () => {
  const run: AgentRun = {
    id: 'r', sessionId: 's', projectId: 'p', sessionTitle: 'A', cwd: '/x', before: 'b', after: 'a',
    startedAt: Date.now(), prompt: 'see ```rm -rf``` here', files: [], reviewed: false
  }
  const md = buildRunReport(run)
  // The injected fence must not contain a raw ``` that would break out of the block.
  assert.ok(!md.includes('```rm -rf```'))
})

test('webhook payloads and URL validation', () => {
  assert.deepEqual(slackPayload('Done', 'body'), { text: '*Done*\nbody' })
  assert.equal(discordPayload('Done', 'body').content, '**Done**\nbody')
  assert.ok(isSlackWebhook('https://hooks.slack.com/services/T/B/x'))
  assert.ok(!isSlackWebhook('https://evil.example/hook'))
  assert.ok(isDiscordWebhook('https://discord.com/api/webhooks/1/abc'))
  assert.ok(!isDiscordWebhook('https://discord.com/channels/1'))
})
