import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionInfo, SessionState, SessionStatus, Shortcut } from '../src/shared/types'
import { usageFromTranscript, priceFor } from '../src/main/lib/usage'
import { newPullRequestUrl, parseNumstat, parseRemote } from '../src/main/lib/remote'
import { claudeHookSettings, withHookSettings, HOOK_STATES } from '../src/main/lib/hooks'
import { detectRunCommand, findLocalUrl, lastLines, stripAnsi } from '../src/main/lib/run'
import { ChainRunner } from '../src/main/chains'
import { PhoneServer } from '../src/main/phone'
import { HookServer } from '../src/main/hookServer'

const prices = { opus: { input: 5, output: 25 }, sonnet: { input: 3, output: 15 } }

test('usage: sums assistant usage, dedupes streamed message ids, prices by model', () => {
  const lines = [
    { type: 'user', message: { content: 'hi' } },
    { type: 'assistant', message: { id: 'm1', model: 'claude-sonnet-4-5', usage: { input_tokens: 10, output_tokens: 1 } } },
    // Same id streamed again with the final numbers: only the last one counts.
    { type: 'assistant', message: { id: 'm1', model: 'claude-sonnet-4-5', usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 } } },
    { type: 'assistant', message: { id: 'm2', model: 'claude-opus-4-5', usage: { input_tokens: 1000, output_tokens: 100 } } }
  ]
  const u = usageFromTranscript(lines.map((l) => JSON.stringify(l)).join('\n') + '\nnot json\n', prices)
  assert.equal(u.turns, 2)
  assert.equal(u.inputTokens, 1100)
  assert.equal(u.outputTokens, 150)
  assert.equal(u.cacheReadTokens, 1000)
  assert.equal(u.cacheWriteTokens, 200)
  // sonnet: 100*3 + 200*3.75 + 1000*0.3 + 50*15 = 2100 ; opus: 1000*5 + 100*25 = 7500 ; per million
  assert.equal(u.costUsd, Math.round(((2100 + 7500) / 1e6) * 10000) / 10000)
  assert.equal(u.model, 'claude-opus-4-5')
  const unpriced = usageFromTranscript(JSON.stringify({ type: 'assistant', message: { id: 'x', model: 'mystery', usage: { input_tokens: 5, output_tokens: 5 } } }), prices)
  assert.equal(unpriced.costUsd, undefined)
  assert.equal(priceFor('claude-opus-5-5', prices)?.input, 5)
})

test('remote parsing: GitHub, Azure (https, ssh, visualstudio), GitLab', () => {
  assert.deepEqual(
    [parseRemote('git@github.com:acme/api.git')?.host, parseRemote('git@github.com:acme/api.git')?.repo],
    ['github', 'api']
  )
  const az = parseRemote('https://acme@dev.azure.com/acme/Payments%20Team/_git/payments-api')!
  assert.equal(az.host, 'azure')
  assert.equal(az.orgUrl, 'https://dev.azure.com/acme')
  assert.equal(az.project, 'Payments Team')
  assert.equal(az.repo, 'payments-api')
  assert.equal(parseRemote('git@ssh.dev.azure.com:v3/acme/Proj/repo')?.project, 'Proj')
  assert.equal(parseRemote('https://acme.visualstudio.com/Proj/_git/repo')?.orgUrl, 'https://acme.visualstudio.com')
  assert.equal(parseRemote('https://gitlab.com/group/sub/repo.git')?.host, 'gitlab')
  const onPrem = parseRemote('https://tfs.corp.local/tfs/DefaultCollection/Billing/_git/invoices')!
  assert.deepEqual([onPrem.host, onPrem.orgUrl, onPrem.project, onPrem.repo], ['azure', 'https://tfs.corp.local/tfs/DefaultCollection', 'Billing', 'invoices'])
  assert.equal(
    newPullRequestUrl(parseRemote('https://github.com/acme/api')!, 'main', 'pod/x'),
    'https://github.com/acme/api/compare/main...pod%2Fx?expand=1'
  )
  assert.match(newPullRequestUrl(az, 'main', 'pod/x'), /pullrequestcreate\?sourceRef=pod%2Fx&targetRef=main$/)
  assert.equal(parseRemote('not a remote'), null)
})

test('numstat parsing handles renames and binaries', () => {
  assert.deepEqual(parseNumstat('3\t1\tsrc/a.ts\n-\t-\timg.png\n2\t0\tsrc/{old => new}/b.ts\n1\t1\tx.ts => y.ts\n'), [
    { path: 'src/a.ts', added: 3, removed: 1 },
    { path: 'img.png', added: 0, removed: 0 },
    { path: 'src/new/b.ts', added: 2, removed: 0 },
    { path: 'y.ts', added: 1, removed: 1 }
  ])
})

test('hook settings: every event posts to Pod and never fails the agent', () => {
  const s = claudeHookSettings() as { hooks: Record<string, { hooks: { command: string }[] }[]> }
  assert.deepEqual(Object.keys(s.hooks).sort(), Object.keys(HOOK_STATES).sort())
  for (const [event, entries] of Object.entries(s.hooks)) {
    const cmd = entries[0].hooks[0].command
    assert.match(cmd, new RegExp(`/hook/\\$POD_SESSION_ID/${event}"`))
    assert.match(cmd, /exit 0$/)
    assert.match(cmd, /hook-token/)
  }
  assert.equal(withHookSettings('claude', '/a b/h.json'), 'claude --settings "/a b/h.json"')
  assert.equal(withHookSettings('claude --settings x', '/h.json'), 'claude --settings x')
})

test('run detection and dev-server URL detection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pod-run-'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { start: 'node .', dev: 'vite' } }))
  assert.equal(detectRunCommand(dir), 'npm run dev')
  writeFileSync(join(dir, 'pnpm-lock.yaml'), '')
  assert.equal(detectRunCommand(dir), 'pnpm dev')
  const py = mkdtempSync(join(tmpdir(), 'pod-run-'))
  writeFileSync(join(py, 'manage.py'), '')
  assert.equal(detectRunCommand(py), 'python manage.py runserver $PORT')
  assert.equal(detectRunCommand(mkdtempSync(join(tmpdir(), 'pod-run-'))), null)

  assert.equal(findLocalUrl('\x1b[32m  ➜  Local:   \x1b[1mhttp://localhost:5173/\x1b[22m\x1b[0m'), 'http://localhost:5173/')
  assert.equal(findLocalUrl('Listening on http://0.0.0.0:3000.'), 'http://localhost:3000')
  assert.equal(findLocalUrl('see https://example.com'), null)
  assert.equal(stripAnsi('\x1b]0;title\x07ok'), 'ok')
  assert.deepEqual(lastLines('a\r\nb\rc\n\n', 2), ['b', 'c'])
})

// ---------------------------------------------------------------------------
// Chain runner with a scripted fake tracker
// ---------------------------------------------------------------------------

class FakeTracker {
  status = new Map<string, SessionStatus>()
  listeners = new Set<(s: SessionStatus) => void>()
  get(id: string): SessionStatus | undefined {
    return this.status.get(id)
  }
  onChange(l: (s: SessionStatus) => void): () => void {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
  set(id: string, state: SessionState): void {
    const s = { id, state, exact: true, at: Date.now() + Math.random() }
    this.status.set(id, s)
    for (const l of [...this.listeners]) l(s)
  }
  waitFor(id: string, states: SessionState[], timeout: number, signal?: AbortSignal): Promise<SessionStatus> {
    return new Promise((resolve, reject) => {
      const cur = this.status.get(id)
      if (cur && states.includes(cur.state)) return resolve(cur)
      const timer = setTimeout(() => (off(), reject(new Error('timeout'))), Math.min(timeout, 5000))
      const off = this.onChange((s) => {
        if (s.id === id && states.includes(s.state)) {
          off()
          clearTimeout(timer)
          resolve(s)
        }
      })
      signal?.addEventListener('abort', () => (off(), clearTimeout(timer), reject(new Error('Cancelled.'))))
    })
  }
}

const sc = (id: string): Shortcut => ({ id, label: id, category: 'c', kind: 'skill', value: id })

test('chain runner waits for each step to finish before sending the next', async () => {
  const tracker = new FakeTracker()
  const sent: string[] = []
  const progress: string[] = []
  const runner = new ChainRunner({
    tracker: tracker as never,
    session: () => ({ id: 's' }) as SessionInfo,
    send: (_id, shortcut) => {
      sent.push(shortcut.id)
      // The agent starts working, then finishes a little later.
      setTimeout(() => tracker.set('s', 'working'), 5)
      setTimeout(() => tracker.set('s', 'done'), 20)
      return shortcut.id
    },
    emit: (p) => progress.push(`${p.state}:${p.step}`)
  })
  tracker.set('s', 'idle')
  await runner.run('s', { ...sc('chain'), kind: 'chain', steps: ['a', 'b', 'c'] }, [sc('a'), sc('b'), sc('c')], 'x')
  assert.deepEqual(sent, ['a', 'b', 'c'])
  assert.deepEqual(progress, ['running:1', 'running:2', 'running:3', 'done:3'])
})

test('chain runner can be cancelled and reports it', async () => {
  const tracker = new FakeTracker()
  const progress: string[] = []
  const runner = new ChainRunner({
    tracker: tracker as never,
    session: () => ({ id: 's' }) as SessionInfo,
    send: (_id, s) => {
      setTimeout(() => tracker.set('s', 'working'), 5)
      return s.id
    },
    emit: (p) => progress.push(p.state)
  })
  const run = runner.run('s', { ...sc('chain'), kind: 'chain' }, [sc('a'), sc('b')], '')
  setTimeout(() => runner.cancel('s'), 30)
  await run
  assert.deepEqual(progress, ['running', 'cancelled'])
  assert.equal(runner.isRunning('s'), false)
})

// ---------------------------------------------------------------------------
// Local servers
// ---------------------------------------------------------------------------

test('phone server: page is public, API needs the token, send works', async () => {
  const sentLines: string[] = []
  const written: string[] = []
  const server = new PhoneServer({
    projects: () => [{ id: 'p', name: 'proj' }],
    sessions: () => [{ id: 's1', projectId: 'p', title: 'Claude Code', kind: 'agent' } as SessionInfo],
    status: () => ({ id: 's1', state: 'waiting', exact: true, at: 1, message: 'Needs permission' }),
    usage: () => undefined,
    lines: () => ['line 1', 'line 2'],
    shortcuts: () => [sc('ship')],
    send: (_id, t) => sentLines.push(t),
    write: (_id, d) => written.push(d),
    runShortcut: async (_id, s) => `/${s}`,
    token: () => 'secret-token-123',
    readOnly: () => false,
    requireApproval: () => false,
    deviceState: () => 'approved'
  })
  const port = 40000 + Math.floor(Math.random() * 10000)
  await server.start(port)
  try {
    const base = `http://127.0.0.1:${port}`
    assert.equal((await fetch(base + '/')).status, 200)
    assert.equal((await fetch(base + '/api/state')).status, 401)
    assert.equal((await fetch(base + '/api/state', { headers: { 'x-pod-token': 'wrong-token-1234' } })).status, 401)
    const h = { 'x-pod-token': 'secret-token-123', 'content-type': 'application/json' }
    const state = await (await fetch(base + '/api/state', { headers: h })).json()
    assert.equal(state.sessions[0].status.state, 'waiting')
    assert.deepEqual(state.sessions[0].lines, ['line 1', 'line 2'])
    await fetch(base + '/api/send', { method: 'POST', headers: h, body: JSON.stringify({ sessionId: 's1', text: 'yes\nplease' }) })
    await fetch(base + '/api/send', { method: 'POST', headers: h, body: JSON.stringify({ sessionId: 's1', key: 'enter' }) })
    assert.deepEqual(sentLines, ['yes please'])
    assert.deepEqual(written, ['\r'])
    const r = await (await fetch(base + '/api/shortcut', { method: 'POST', headers: h, body: JSON.stringify({ sessionId: 's1', shortcutId: 'ship' }) })).json()
    assert.equal(r.line, '/ship')
    assert.equal((await fetch(base + '/api/send', { method: 'POST', headers: h, body: JSON.stringify({ sessionId: 'nope', text: 'x' }) })).status, 404)
  } finally {
    server.stop()
  }
})

test('hook server: checks the token and forwards events with their payload', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pod-home-'))
  const oldHome = process.env.HOME
  process.env.HOME = home
  process.env.USERPROFILE = home
  mkdirSync(join(home, '.pod'), { recursive: true })
  const got: [string, string, unknown][] = []
  const server = new HookServer((id, ev, p) => got.push([id, ev, p.transcript_path]))
  try {
    await server.start()
    const port = Number(readFileSync(join(home, '.pod', 'hook-port'), 'utf8'))
    const token = readFileSync(join(home, '.pod', 'hook-token'), 'utf8')
    const id = '123e4567-e89b-12d3-a456-426614174000'
    const url = `http://127.0.0.1:${port}/hook/${id}/Stop`
    assert.equal((await fetch(url, { method: 'POST', headers: { 'x-pod-token': 'x' } })).status, 403)
    assert.equal((await fetch(`http://127.0.0.1:${port}/hook/${id}/Bogus`, { method: 'POST', headers: { 'x-pod-token': token } })).status, 404)
    const ok = await fetch(url, { method: 'POST', headers: { 'x-pod-token': token }, body: JSON.stringify({ transcript_path: '/t.jsonl' }) })
    assert.equal(ok.status, 204)
    assert.deepEqual(got, [[id, 'Stop', '/t.jsonl']])
  } finally {
    server.stop()
    process.env.HOME = oldHome
  }
})
