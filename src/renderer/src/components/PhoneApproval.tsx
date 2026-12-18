import { useEffect, useState } from 'react'
import type { PhoneDevice } from '@shared/types'
import { errMsg, useStore } from '../store'

/** Shows a prompt when a new phone asks to connect, so a stolen token alone is not enough. */
export function PhoneApproval(): JSX.Element | null {
  const { showToast } = useStore.getState()
  const [queue, setQueue] = useState<PhoneDevice[]>([])
  useEffect(() => {
    // Any devices already waiting when the window opened.
    window.pod.phone.devices().then((d) => setQueue(d.pending)).catch(() => undefined)
    return window.pod.phone.onPending((d) => setQueue((q) => (q.some((x) => x.id === d.id) ? q : [...q, d])))
  }, [])
  const dev = queue[0]
  if (!dev) return null
  const act = async (fn: () => Promise<unknown>, msg: string): Promise<void> => {
    try {
      await fn()
      showToast(msg)
    } catch (e) {
      showToast(errMsg(e))
    } finally {
      setQueue((q) => q.filter((x) => x.id !== dev.id))
    }
  }
  return (
    <div className="modal-backdrop" onMouseDown={() => undefined}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>A phone wants to connect</h2>
        <p>
          <b>{dev.name}</b> at <code>{dev.ip}</code> has the pairing code and is asking to control your agents from the phone
          companion.
        </p>
        <p className="muted small">Approve it only if this is your device. You can remove it later in Settings → Phone.</p>
        <div className="modal-actions">
          <button className="btn danger" onClick={() => act(() => window.pod.phone.deny(dev.id), 'Device blocked.')}>
            Block
          </button>
          <button className="btn primary" onClick={() => act(() => window.pod.phone.approve(dev.id), `Approved ${dev.name}.`)}>
            Approve this device
          </button>
        </div>
      </div>
    </div>
  )
}
