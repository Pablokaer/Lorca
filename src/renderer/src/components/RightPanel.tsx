import { useCallback, useState } from 'react'
import { useActiveRoot, useStore } from '../store'
import { FileTree } from './FileTree'
import { ChangesPanel } from './ChangesPanel'
import { WorkPanel } from './WorkPanel'
import { ReviewPanel } from './ReviewPanel'

export function RightPanel(): JSX.Element | null {
  const active = useActiveRoot()
  const tab = useStore((s) => s.rightTab)
  const { set } = useStore.getState()
  const [count, setCount] = useState<number | null>(null)
  const onCount = useCallback((n: number) => setCount(n), [])

  if (!active) return null
  const tabs = [
    ['files', 'Files'],
    ['changes', 'Changes'],
    ['work', 'Work'],
    ['review', 'Review']
  ] as const
  return (
    <div className="right-inner">
      <div className="right-tabs">
        {tabs.map(([key, label]) => (
          <button key={key} className={`rtab ${tab === key ? 'active' : ''}`} onClick={() => set({ rightTab: key })}>
            {label} {key === 'changes' && count ? <span className="badge">{count}</span> : null}
          </button>
        ))}
      </div>
      {/* Changes stays mounted so its count stays current while other tabs are shown. */}
      <div className="right-body" style={{ display: tab === 'files' ? 'flex' : 'none' }}>
        <FileTree projectId={active.projectId} root={active.root} />
      </div>
      <div className="right-body" style={{ display: tab === 'changes' ? 'flex' : 'none' }}>
        <ChangesPanel key={active.root} projectId={active.projectId} root={active.root} session={active.session} onCount={onCount} />
      </div>
      {tab === 'work' && (
        <div className="right-body" style={{ display: 'flex' }}>
          <WorkPanel key={active.projectId} projectId={active.projectId} />
        </div>
      )}
      {tab === 'review' && (
        <div className="right-body" style={{ display: 'flex' }}>
          <ReviewPanel key={active.root} projectId={active.projectId} root={active.root} />
        </div>
      )}
    </div>
  )
}
