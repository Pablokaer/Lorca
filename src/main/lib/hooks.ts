/** Claude Code hook events Lorca listens to, and the session state each one means. */
export const HOOK_STATES = {
  SessionStart: 'idle',
  UserPromptSubmit: 'working',
  PostToolUse: 'working',
  Notification: 'waiting',
  Stop: 'done'
} as const

export type HookEvent = keyof typeof HOOK_STATES

export function isHookEvent(x: string): x is HookEvent {
  return Object.prototype.hasOwnProperty.call(HOOK_STATES, x)
}

/**
 * Settings JSON passed to Claude Code with --settings. Each hook posts its JSON payload
 * to Lorca. The port and token are read from files at call time, so agents that survive a
 * Lorca restart (tmux) keep reporting to the new Lorca process.
 */
export function claudeHookSettings(): object {
  // UserPromptSubmit waits for Lorca to snapshot the code before the agent starts changing it.
  const cmd = (event: HookEvent): string =>
    [
      '[ -n "$POD_SESSION_ID" ] && [ -f "$HOME/.pod/hook-port" ] &&',
      `curl -s -m ${event === 'UserPromptSubmit' ? 15 : 3} -X POST`,
      '-H "x-pod-token: $(cat "$HOME/.pod/hook-token")"',
      '-H "content-type: application/json" --data-binary @-',
      `"http://127.0.0.1:$(cat "$HOME/.pod/hook-port")/hook/$POD_SESSION_ID/${event}"`,
      '>/dev/null 2>&1; exit 0'
    ].join(' ')
  const entry = (event: HookEvent, matcher?: string): object[] => [
    { ...(matcher !== undefined ? { matcher } : {}), hooks: [{ type: 'command', command: cmd(event), timeout: event === 'UserPromptSubmit' ? 20 : 5 }] }
  ]
  return {
    hooks: {
      SessionStart: entry('SessionStart'),
      UserPromptSubmit: entry('UserPromptSubmit'),
      PostToolUse: entry('PostToolUse', '*'),
      Notification: entry('Notification'),
      Stop: entry('Stop')
    }
  }
}

/** Adds `--settings <file>` to a claude command line, quoted for POSIX shells and PowerShell. */
export function withHookSettings(command: string, settingsFile: string): string {
  if (/--settings(\s|=)/.test(command)) return command
  const quoted = `"${settingsFile.replace(/"/g, '\\"')}"`
  return `${command} --settings ${quoted}`
}
