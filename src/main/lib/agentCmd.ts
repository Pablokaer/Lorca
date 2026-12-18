import type { AgentDefinition } from '@shared/types'

export interface AgentRunOptions {
  /** Model id (Claude Code: --model). */
  model?: string
  /** Permission posture (Claude Code only). */
  permissionMode?: 'default' | 'plan' | 'yolo'
}

/**
 * Builds the command typed into the shell for an agent, applying a profile's model and
 * permission posture. Only Claude Code takes these flags; other CLIs keep their command.
 *
 * Kept pure (no Electron, no fs) so it can be unit-tested.
 */
export function buildAgentCommand(agent: AgentDefinition, opts: AgentRunOptions = {}): string {
  let command = agent.command
  if (!command) return command
  const isClaude = agent.hooks === 'claude'
  // Ollama takes the model as a positional argument: `ollama run <model>`.
  if (!isClaude && /\bollama run\b/.test(command) && opts.model) return `${command} ${shellArg(opts.model)}`
  if (isClaude && opts.model) command += ` --model ${shellArg(opts.model)}`
  if (isClaude && opts.permissionMode === 'plan') command += ' --permission-mode plan'
  if (isClaude && opts.permissionMode === 'yolo') command += ' --dangerously-skip-permissions'
  return command
}

/** Quotes a value for the shell when it contains anything beyond safe command characters. */
export function shellArg(value: string): string {
  if (/^[\w.:/-]+$/.test(value)) return value
  return `'${value.replace(/'/g, `'\\''`)}'`
}
