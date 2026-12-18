import type { Schedule } from '@shared/types'

/** True when `s` should run at `now` (local time) and has not run in this minute slot today. */
export function isDue(s: Schedule, now: Date): boolean {
  if (!s.enabled) return false
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.time)
  if (!m) return false
  const h = Number(m[1])
  const min = Number(m[2])
  if (!s.days.includes(now.getDay())) return false
  const slot = new Date(now)
  slot.setHours(h, min, 0, 0)
  const diff = now.getTime() - slot.getTime()
  // Fire within 5 minutes after the slot (covers sleep/wake), once per slot.
  if (diff < 0 || diff > 5 * 60_000) return false
  return !s.lastRun || s.lastRun < slot.getTime()
}

/** Next time a schedule will run, for display. */
export function nextRun(s: Schedule, from: Date): Date | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.time)
  if (!m || !s.days.length) return null
  for (let i = 0; i < 8; i++) {
    const d = new Date(from)
    d.setDate(d.getDate() + i)
    d.setHours(Number(m[1]), Number(m[2]), 0, 0)
    if (d.getTime() > from.getTime() && s.days.includes(d.getDay())) return d
  }
  return null
}
