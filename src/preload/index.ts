import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { PodApi } from './api'

function listen<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const handler = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}
const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

const api: PodApi = {
  security: {
    get: call('security:get'),
    save: call('security:save'),
    session: call('security:session'),
    run: call('security:run'),
    authorize: call('security:authorize'),
    reports: call('security:reports')
  },
  ui: {
    clipboardRead: call('clipboard:read'),
    clipboardWrite: call('clipboard:write'),
    zoom: call('window:zoom'),
    devtools: call('window:devtools'),
    reportError: call('renderer:error'),
    agentsAvailable: call('agents:available'),
    securityStatus: call('security:status'),
    clearTokens: call('security:clearTokens')
  },
  runs: {
    list: call('runs:list'),
    diff: call('runs:diff'),
    revert: call('runs:revert'),
    commit: call('runs:commit'),
    mark: call('runs:mark'),
    remove: call('runs:remove'),
    report: call('runs:report'),
    last: call('runs:last'),
    reviewer: call('runs:reviewer'),
    sendAnswer: call('runs:sendAnswer'),
    onUpdate: (cb) => listen('run:update', cb)
  },
  checks: {
    all: call('checks:all'),
    run: call('checks:run'),
    detect: call('checks:detect'),
    onUpdate: (cb) => listen('check:update', cb)
  },
  review: { start: call('review:start') },
  permissions: { get: call('permissions:get'), set: call('permissions:set'), presets: call('permissions:presets') },
  autopilot: {
    items: call('autopilot:items'),
    tick: call('autopilot:tick'),
    forget: call('autopilot:forget'),
    onUpdate: (cb) => listen('autopilot:update', cb)
  },
  schedules: { run: call('schedule:run'), save: call('schedule:save') },
  history: { list: call('history:list'), read: call('history:read'), search: call('history:search'), remove: call('history:remove') },
  diagnostics: { doctor: call('doctor:run'), copy: call('diagnostics:copy'), openLogs: call('logs:open') },
  safety: { scanOutgoing: call('git:scanOutgoing'), installHook: call('git:installHook') },
  push: { test: call('push:test') },
  files: call('fs:files'),
  applyBackground: call('app:applyBackground'),
  raceRank: call('race:rank'),
  projects: {
    list: call('projects:list'),
    openLocal: call('projects:openLocal'),
    clone: call('projects:clone'),
    remove: call('projects:remove'),
    update: call('projects:update'),
    setTrust: call('projects:setTrust'),
    onChanged: (cb) => listen('projects:changed', cb),
    detectRun: call('projects:detectRun'),
    onCloneProgress: (cb) => listen('clone:progress', cb)
  },
  pickFolder: call('dialog:pickFolder'),
  settings: {
    get: call('settings:get'),
    update: call('settings:update'),
    setAzurePat: call('settings:setAzurePat'),
    testAzure: call('settings:testAzure')
  },
  phone: {
    info: call('phone:info'),
    rotate: call('phone:rotate'),
    devices: call('phone:devices'),
    approve: call('phone:approve'),
    deny: call('phone:deny'),
    forget: call('phone:forget'),
    onPending: (cb) => listen('phone:pending', cb)
  },
  sessions: {
    list: call('sessions:list'),
    usage: call('session:usage'),
    projectUsage: call('project:usage'),
    rename: call('session:rename'),
    handoff: call('session:handoff'),
    runTests: call('tests:run'),
    onStatus: (cb) => listen('session:status', cb),
    onUsage: (cb) => listen('session:usage', cb),
    onAdded: (cb) => listen('session:added', cb),
    onRemoved: (cb) => listen('session:removed', cb),
    onUpdate: (cb) => listen('session:update', cb)
  },
  pins: {
    list: call('pins:list'),
    add: call('pins:add'),
    remove: call('pins:remove'),
    inject: call('pins:inject')
  },
  memory: {
    get: call('memory:get'),
    save: call('memory:save')
  },
  search: {
    find: call('search:find'),
    replace: call('search:replace')
  },
  metrics: { get: call('metrics:get') },
  runsTimeline: { events: call('runs:events') },
  supervisor: { start: call('supervisor:start') },
  ollama: { models: call('ollama:models') },
  mcp: { get: call('mcp:get'), save: call('mcp:save') },
  blame: call('git:blame'),
  approvals: {
    list: call('approvals:list'),
    resolve: call('approvals:resolve'),
    onChanged: (cb) => listen('approvals:changed', cb)
  },
  pty: {
    create: call('pty:create'),
    write: (id, data) => ipcRenderer.send('pty:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
    kill: call('pty:kill'),
    runShortcut: call('pty:runShortcut'),
    sendText: call('pty:sendText'),
    tail: call('pty:tail'),
    restoreBuffer: call('pty:restoreBuffer'),
    revive: call('pty:revive'),
    onData: (cb) => listen('pty:data', cb),
    onExit: (cb) => listen('pty:exit', cb),
    onFocusRequest: (cb) => listen('session:focus', cb)
  },
  layout: {
    get: call('layout:get'),
    save: (patch) => ipcRenderer.send('layout:save', patch)
  },
  app: { quitCompletely: call('app:quitCompletely') },
  chains: { cancel: call('chain:cancel'), onProgress: (cb) => listen('chain:progress', cb) },
  run: { start: call('run:start') },
  races: {
    start: call('race:start'),
    list: call('race:list'),
    compare: call('race:compare'),
    diff: call('race:diff'),
    pick: call('race:pick'),
    forget: call('race:forget')
  },
  worktrees: { list: call('worktrees:list'), remove: call('worktrees:remove'), merge: call('worktree:merge') },
  git: {
    status: call('git:status'),
    diff: call('git:diff'),
    stage: call('git:stage'),
    unstage: call('git:unstage'),
    discard: call('git:discard'),
    commit: call('git:commit'),
    push: call('git:push'),
    ahead: call('git:ahead'),
    pr: call('git:pr')
  },
  forge: { workItems: call('forge:workItems'), startWorkItem: call('forge:startWorkItem'), review: call('forge:review') },
  fs: {
    list: call('fs:list'),
    open: call('fs:open'),
    reveal: call('fs:reveal'),
    watch: call('fs:watch'),
    read: call('fs:read'),
    write: call('fs:write'),
    onChanged: (cb) => listen('fs:changed', cb)
  },
  skills: { list: call('skills:list'), bundled: call('skills:bundled'), install: call('skills:install'), create: call('skills:create') },
  shortcuts: { list: call('shortcuts:list'), editUserFile: call('shortcuts:editUserFile') },
  updates: {
    status: call('update:status'),
    check: call('update:check'),
    install: call('update:install'),
    onStatus: (cb) => listen('update:status', cb)
  },
  appInfo: call('app:info'),
  onToast: (cb) => listen('toast', cb),
  openExternal: call('shell:openExternal'),
  platform: process.platform
} as PodApi

contextBridge.exposeInMainWorld('pod', api)
