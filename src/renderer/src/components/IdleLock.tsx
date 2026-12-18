import { useEffect, useState } from 'react'
import { useStore } from '../store'

/**
 * Optional privacy lock: after the chosen idle time, Lorca blurs the window so its contents are
 * not visible over your shoulder. It is not a password — agents keep running behind it — it
 * only hides what is on screen until you click to return.
 */
export function IdleLock(): JSX.Element | null {
  const minutes = useStore((s) => s.settings?.lockAfterMin ?? 0)
  const [locked, setLocked] = useState(false)

  useEffect(() => {
    if (!minutes) {
      setLocked(false)
      return
    }
    let timer: ReturnType<typeof setTimeout>
    const reset = (): void => {
      clearTimeout(timer)
      if (!locked) timer = setTimeout(() => setLocked(true), minutes * 60_000)
    }
    const events = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart']
    for (const e of events) window.addEventListener(e, reset, { passive: true })
    const onBlur = (): void => setLocked(true)
    window.addEventListener('blur', onBlur)
    reset()
    return () => {
      clearTimeout(timer)
      for (const e of events) window.removeEventListener(e, reset)
      window.removeEventListener('blur', onBlur)
    }
  }, [minutes, locked])

  if (!locked) return null
  return (
    <div className="idle-lock" onClick={() => setLocked(false)}>
      <div className="idle-lock-card">
        <span className="logo" />
        <h2>Lorca is locked</h2>
        <p className="muted">Hidden while you were away. Your agents kept running.</p>
        <button className="btn primary" onClick={() => setLocked(false)}>
          Click to return
        </button>
      </div>
    </div>
  )
}
