import { execFileSync } from 'node:child_process'
import { platform, userInfo } from 'node:os'

/**
 * Apps started from Finder / the dock / a desktop launcher get a minimal PATH, so git,
 * node or agent CLIs installed with Homebrew, nvm or npm -g are not found. Ask the user's
 * login shell for its PATH once at startup and use that.
 */
export function loadLoginShellPath(): void {
  if (platform() === 'win32') return
  const shell = process.env.SHELL || userInfo().shell || '/bin/bash'
  const marker = '__POD_PATH__'
  try {
    const out = execFileSync(shell, ['-ilc', `printf '${marker}%s${marker}' "$PATH"`], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' }
    })
    const m = new RegExp(`${marker}(.*)${marker}`).exec(out)
    if (m && m[1]) {
      const merged = new Set([...m[1].split(':'), ...(process.env.PATH ?? '').split(':')].filter(Boolean))
      process.env.PATH = [...merged].join(':')
    }
  } catch {
    // Keep the inherited PATH if the shell is slow or misbehaves.
  }
}
