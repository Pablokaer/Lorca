import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildAgentCommand } from '../src/main/lib/agentCmd.ts'
import { parseMcp, serializeMcp } from '../src/main/lib/mcp.ts'
import { parseBlamePorcelain } from '../src/main/lib/blame.ts'
import type { AgentDefinition } from '../src/shared/types.ts'

const ollama: AgentDefinition = { label: 'Ollama (local)', command: 'ollama run', skillInvocation: 'prompt' }
const claude: AgentDefinition = { label: 'Claude Code', command: 'claude', skillInvocation: 'slash', hooks: 'claude' }

test('Ollama agent takes the model as a positional arg; Claude keeps --model', () => {
  assert.equal(buildAgentCommand(ollama, { model: 'llama3.1' }), 'ollama run llama3.1')
  assert.equal(buildAgentCommand(ollama), 'ollama run')
  assert.equal(buildAgentCommand(claude, { model: 'opus' }), 'claude --model opus')
})

test('MCP parse/serialize round-trips and keeps unrelated keys', () => {
  const servers = parseMcp('{"mcpServers":{"fs":{"command":"npx","args":["-y","server-fs"]}},"other":1}')
  assert.equal(servers.length, 1)
  assert.equal(servers[0].name, 'fs')
  assert.deepEqual(servers[0].args, ['-y', 'server-fs'])

  const out = serializeMcp([{ name: 'db', command: 'uvx', args: ['mcp-db'] }], '{"other":1}')
  const back = JSON.parse(out)
  assert.equal(back.other, 1) // unrelated keys preserved
  assert.equal(back.mcpServers.db.command, 'uvx')

  // Malformed input is tolerated.
  assert.deepEqual(parseMcp('not json'), [])
  // Entries without a command are dropped.
  assert.equal(parseMcp('{"mcpServers":{"x":{}}}').length, 0)
})

test('parseBlamePorcelain reads author/time/summary and carries commit info forward', () => {
  const porcelain = [
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 2',
    'author Alice',
    'author-time 1700000000',
    'summary First commit',
    '\tconst a = 1',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2 2',
    '\tconst b = 2',
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 3 3 1',
    'author Bob',
    'author-time 1700000100',
    'summary Second',
    '\tconst c = 3'
  ].join('\n')
  const lines = parseBlamePorcelain(porcelain)
  assert.equal(lines.length, 3)
  assert.equal(lines[0].author, 'Alice')
  assert.equal(lines[0].commit, 'aaaaaaaa')
  // Line 2 shares the first commit, so author carries over (git omits it on repeats).
  assert.equal(lines[1].author, 'Alice')
  assert.equal(lines[1].line, 2)
  assert.equal(lines[2].author, 'Bob')
  assert.equal(lines[2].summary, 'Second')
})
