import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

const MAX_BYTES = 2 * 1024 * 1024
let file: string | null = null

/** Plain-text log with one rotation (pod.log, pod.log.1). Never throws. */
export function initLog(path: string): void {
  file = path
  try {
    mkdirSync(dirname(path), { recursive: true })
  } catch {
    /* ignore */
  }
}

function write(level: string, parts: unknown[]): void {
  const text = parts
    .map((p) => (p instanceof Error ? `${p.message}\n${p.stack ?? ''}` : typeof p === 'string' ? p : safeJson(p)))
    .join(' ')
  const line = `${new Date().toISOString()} ${level} ${text}\n`
  if (level !== 'DEBUG') (level === 'ERROR' ? console.error : console.log)(line.trimEnd())
  if (!file) return
  try {
    if (existsSync(file) && statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`)
    appendFileSync(file, line)
  } catch {
    /* logging must never break the app */
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

export const log = {
  info: (...p: unknown[]) => write('INFO', p),
  warn: (...p: unknown[]) => write('WARN', p),
  error: (...p: unknown[]) => write('ERROR', p),
  debug: (...p: unknown[]) => write('DEBUG', p)
}

export function logTail(lines: number): string {
  if (!file || !existsSync(file)) return ''
  try {
    return readFileSync(file, 'utf8').split('\n').slice(-lines - 1).join('\n')
  } catch {
    return ''
  }
}

export function logFile(): string | null {
  return file
}
