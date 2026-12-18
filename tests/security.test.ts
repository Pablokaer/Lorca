import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SECURITY_ACTIONS } from '../src/main/lib/securityActions'
import { buildSecuritySteps, reportPathFor } from '../src/main/lib/securityRun'

test('built-in security actions include a one-click full review that writes a report', () => {
  const ids = DEFAULT_SECURITY_ACTIONS.map((a) => a.id)
  for (const id of ['deps', 'sast', 'secrets', 'config', 'full', 'dynamic']) assert.ok(ids.includes(id), id)
  const full = DEFAULT_SECURITY_ACTIONS.find((a) => a.id === 'full')!
  assert.equal(full.kind, 'static')
  assert.ok(full.steps.length >= 5, 'full review runs several checks')
  assert.ok(full.steps.some((s) => (s.prompt ?? '').includes('{{reportPath}}')), 'full review writes a report')
  assert.equal(DEFAULT_SECURITY_ACTIONS.find((a) => a.id === 'dynamic')!.kind, 'dynamic')
})

test('reportPathFor uses the report dir and a timestamp', () => {
  const p = reportPathFor('security/', new Date('2026-12-16T20:03:00Z'))
  assert.equal(p, 'security/security-report-2026-12-16-20-03.md')
})

test('buildSecuritySteps maps skills, prompts and shell, and fills tokens', () => {
  const action = {
    id: 'x',
    label: 'X',
    description: '',
    kind: 'static' as const,
    steps: [
      { label: 'Code review', skill: 'security-check', prompt: 'full' },
      { label: 'Report', prompt: 'Write to {{reportPath}} now' },
      { label: 'Ping', shell: 'curl -I {{target}}' }
    ]
  }
  const steps = buildSecuritySteps(action, 'security/r.md', 'http://localhost:3000')
  assert.deepEqual(
    steps.map((s) => [s.kind, s.value, s.presetArgs ?? null]),
    [
      ['skill', 'security-check', 'full'],
      ['prompt', 'Write to security/r.md now', null],
      ['shell', 'curl -I http://localhost:3000', null]
    ]
  )
})

test('dynamic skill step receives the target as the chain argument, not a preset', () => {
  const dyn = DEFAULT_SECURITY_ACTIONS.find((a) => a.id === 'dynamic')!
  const steps = buildSecuritySteps(dyn, 'security/r.md', 'http://localhost:8080')
  // One skill step with no preset args: the chain passes the target as the argument.
  assert.equal(steps.length, 1)
  assert.equal(steps[0].kind, 'skill')
  assert.equal(steps[0].value, 'dynamic-scan')
  assert.equal(steps[0].presetArgs, undefined)
})
