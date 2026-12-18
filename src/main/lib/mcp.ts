import type { McpServer } from '@shared/types'

/**
 * Reads/writes the MCP servers a project exposes to agents, stored in `.mcp.json`
 * (the format Claude Code and other MCP clients read). Pure parse/serialize, unit-tested.
 */
export function parseMcp(json: string): McpServer[] {
  let obj: { mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }> }
  try {
    obj = JSON.parse(json)
  } catch {
    return []
  }
  const servers = obj.mcpServers ?? {}
  const out: McpServer[] = []
  for (const [name, v] of Object.entries(servers)) {
    if (!v || typeof v.command !== 'string') continue
    out.push({
      name,
      command: v.command,
      args: Array.isArray(v.args) ? v.args.map(String) : undefined,
      env: v.env && typeof v.env === 'object' ? v.env : undefined
    })
  }
  return out
}

/** Serializes servers back to the `.mcp.json` shape (stable key order), merging extra keys. */
export function serializeMcp(servers: McpServer[], existing = '{}'): string {
  let base: Record<string, unknown> = {}
  try {
    base = JSON.parse(existing)
  } catch {
    base = {}
  }
  const mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> = {}
  for (const s of servers) {
    if (!s.name || !s.command) continue
    mcpServers[s.name] = {
      command: s.command,
      ...(s.args && s.args.length ? { args: s.args } : {}),
      ...(s.env && Object.keys(s.env).length ? { env: s.env } : {})
    }
  }
  return JSON.stringify({ ...base, mcpServers }, null, 2) + '\n'
}
