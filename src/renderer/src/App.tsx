import { useEffect } from 'react'
import { useStore } from './store'
import { ProjectSidebar } from './components/ProjectSidebar'
import { TerminalArea } from './components/TerminalArea'
import { RightPanel } from './components/RightPanel'
import { handleAppShortcut } from './keys'
import { CommandBar } from './components/CommandBar'
import { QuickOpen } from './components/QuickOpen'
import { SupervisorDialog } from './components/SupervisorDialog'
import { ProjectSettings } from './components/ProjectSettings'
import { SecretsDialog, CheckOutput } from './components/Dialogs'
import { startTranslation } from './i18n'
import { PhoneApproval } from './components/PhoneApproval'
import { ApprovalBar } from './components/ApprovalBar'
import { IdleLock } from './components/IdleLock'
import { SettingsModal } from './components/SettingsModal'
import { CloneDialog } from './components/CloneDialog'
import { SkillsManager } from './components/SkillsManager'
import { SkillBuilder } from './components/SkillBuilder'
import type { UpdateStatus } from '@shared/types'
import { useState } from 'react'

export function App(): JSX.Element {
  const loadProjects = useStore((s) => s.loadProjects)
  const set = useStore((s) => s.set)
  const cloneOpen = useStore((s) => s.cloneOpen)
  const skillsOpen = useStore((s) => s.skillsOpen)
  const settingsOpen = useStore((s) => s.settingsOpen)
  const skillBuilderOpen = useStore((s) => s.skillBuilderOpen)
  const commandOpen = useStore((s) => s.commandOpen)
  const leftHidden = useStore((s) => s.leftHidden)
  const rightHidden = useStore((s) => s.rightHidden)
  const projectSettingsOpen = useStore((s) => s.projectSettingsOpen)
  const secrets = useStore((s) => s.secrets)
  const checkView = useStore((s) => s.checkView)
  const language = useStore((s) => s.settings?.language)
  useEffect(() => startTranslation(language ?? 'auto'), [language])
  const theme = useStore((s) => s.settings?.theme)
  useEffect(() => {
    document.documentElement.dataset.theme = theme ?? 'dark'
  }, [theme])
  // Agent approval requests, surfaced as a banner.
  useEffect(() => {
    window.pod.approvals.list().then((approvals) => set({ approvals }))
    return window.pod.approvals.onChanged((approvals) => set({ approvals }))
  }, [set])
  // Reload projects when trust or project-provided actions change in the main process.
  useEffect(() => window.pod.projects.onChanged(() => useStore.getState().loadProjects()), [])
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  useEffect(() => window.pod.updates.onStatus(setUpdate), [])
  const toast = useStore((s) => s.toast)

  useEffect(() => {
    loadProjects()
    window.pod.settings.get().then((settings) => set({ settings }))
    // First run: offer to install the bundled skills so the overlay's commands exist.
    window.pod.skills.bundled().then((bundled) => {
      let prompted = false
      try {
        prompted = localStorage.getItem('pod.skillsPrompted') === '1'
        localStorage.setItem('pod.skillsPrompted', '1')
      } catch {
        /* storage unavailable: just skip the reminder */
        prompted = true
      }
      if (!prompted && bundled.some((s) => !s.installed)) set({ skillsOpen: true })
    })
  }, [loadProjects, set])

  // Ctrl/Cmd+K toggles the shortcuts overlay from anywhere outside the terminal
  // (the terminal forwards the same key itself, see TerminalView).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      handleAppShortcut(e)
    }
    // Coming back to the window counts as having seen the visible terminal.
    const onFocus = (): void => {
      const st = useStore.getState()
      const sid = st.selectedProjectId ? st.activeSession[st.selectedProjectId] : undefined
      if (sid && st.unread[sid]) st.set({ unread: { ...st.unread, [sid]: false } })
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('focus', onFocus)
    }
  }, [set])

  return (
    <div className={`app ${leftHidden ? 'no-left' : ''} ${rightHidden ? 'no-right' : ''}`}>
      {!leftHidden && <ProjectSidebar />}
      <main className="center">
        <TerminalArea />
      </main>
      {!rightHidden && (
        <aside className="right">
          <RightPanel />
        </aside>
      )}
      {cloneOpen && <CloneDialog />}
      {skillsOpen && <SkillsManager />}
      {settingsOpen && <SettingsModal />}
      {skillBuilderOpen && <SkillBuilder />}
      {commandOpen && <CommandBar />}
      <QuickOpen />
      <SupervisorDialog />
      {projectSettingsOpen && <ProjectSettings projectId={projectSettingsOpen} />}
      {secrets && <SecretsDialog />}
      {checkView && <CheckOutput sessionId={checkView} />}
      {update?.state === 'ready' && (
        <div className="update-banner">
          Lorca {update.version} is ready.
          <button className="btn small primary" onClick={() => window.pod.updates.install()}>
            Restart and update
          </button>
          <button className="icon-btn" onClick={() => setUpdate(null)}>
            Later
          </button>
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
      <ApprovalBar />
      <PhoneApproval />
      <IdleLock />
    </div>
  )
}
