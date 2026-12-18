import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** Best guess at the command that starts a project's app, or null. */
export function detectRunCommand(dir: string): string | null {
  const pkgFile = join(dir, 'package.json')
  if (existsSync(pkgFile)) {
    try {
      const scripts = (JSON.parse(readFileSync(pkgFile, 'utf8')).scripts ?? {}) as Record<string, string>
      const script = ['dev', 'start', 'serve'].find((s) => scripts[s])
      if (script) {
        const pm = existsSync(join(dir, 'pnpm-lock.yaml'))
          ? 'pnpm'
          : existsSync(join(dir, 'yarn.lock'))
            ? 'yarn'
            : existsSync(join(dir, 'bun.lockb')) || existsSync(join(dir, 'bun.lock'))
              ? 'bun'
              : 'npm'
        return pm === 'npm' ? `npm run ${script}` : `${pm} ${pm === 'bun' ? 'run ' : ''}${script}`
      }
    } catch {
      /* unreadable package.json */
    }
  }
  if (existsSync(join(dir, 'manage.py'))) return 'python manage.py runserver $PORT'
  const entries = safeList(dir)
  if (entries.some((f) => f.endsWith('.csproj'))) return 'dotnet watch run'
  if (existsSync(join(dir, 'Makefile')) && /^run:/m.test(readFileSync(join(dir, 'Makefile'), 'utf8'))) return 'make run'
  if (existsSync(join(dir, 'Cargo.toml'))) return 'cargo run'
  if (existsSync(join(dir, 'go.mod'))) return 'go run .'
  return null
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>]/g

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '')
}

/** First local URL a dev server prints, normalised so it can be loaded. */
export function findLocalUrl(output: string): string | null {
  const m = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{2,5})?(?:\/[^\s'"<>)\]]*)?/i.exec(stripAnsi(output))
  if (!m) return null
  return m[0].replace('0.0.0.0', 'localhost').replace(/\[::1?\]/, 'localhost').replace(/[.,;]+$/, '')
}

/** Last `n` printable lines of terminal output (for the phone page). */
export function lastLines(output: string, n: number): string[] {
  const clean = stripAnsi(output)
    .replace(/\r(?!\n)/g, '\n')
    .split(/\r?\n/)
    .map((l) => l.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trimEnd())
  while (clean.length && !clean[clean.length - 1]) clean.pop()
  return clean.slice(-n)
}
