import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { UpdateStatus } from '@shared/types'

/**
 * Auto-update from GitHub Releases. Only active in packaged builds that were published with
 * a "publish" config (electron-builder then writes app-update.yml next to the app).
 */
export class Updater {
  status: UpdateStatus = { state: 'idle' }
  private updater: typeof import('electron-updater').autoUpdater | null = null

  constructor(private emit: (s: UpdateStatus) => void) {}

  private set(s: UpdateStatus): void {
    this.status = s
    this.emit(s)
  }

  available(): boolean {
    return app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml'))
  }

  async check(): Promise<UpdateStatus> {
    if (!this.available()) {
      this.set({ state: 'disabled', error: 'Updates work in installed builds published to GitHub Releases.' })
      return this.status
    }
    if (!this.updater) {
      const { autoUpdater } = await import('electron-updater')
      autoUpdater.autoDownload = true
      autoUpdater.autoInstallOnAppQuit = true
      autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }))
      autoUpdater.on('update-available', (i) => this.set({ state: 'downloading', version: i.version }))
      autoUpdater.on('update-not-available', () => this.set({ state: 'none' }))
      autoUpdater.on('update-downloaded', (i) => this.set({ state: 'ready', version: i.version }))
      autoUpdater.on('error', (e) => this.set({ state: 'error', error: String(e?.message ?? e) }))
      this.updater = autoUpdater
    }
    await this.updater.checkForUpdates().catch((e) => this.set({ state: 'error', error: String(e?.message ?? e) }))
    return this.status
  }

  install(): void {
    this.updater?.quitAndInstall()
  }
}
