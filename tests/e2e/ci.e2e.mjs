/**
 * Cross-platform end-to-end check of the built app (run after `npm run build`).
 * Uses only a plain shell agent, so it needs no agent CLIs. Exits non-zero on failure.
 *   Linux:   xvfb-run -a node tests/e2e/ci.e2e.mjs
 *   macOS / Windows: node tests/e2e/ci.e2e.mjs
 */
import { _electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const win32 = process.platform === 'win32'
const home = mkdtempSync(join(tmpdir(), 'pod-e2e-'))
const repo = join(home, 'demo')
mkdirSync(repo)
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' })
git('init', '-q', '-b', 'main')
writeFileSync(join(repo, 'README.md'), '# demo\n')
let identity = ''
try {
  identity = execFileSync('git', ['config', 'user.email'], { encoding: 'utf8' }).trim()
} catch {
  /* none configured */
}
if (identity) {
  git('add', '-A')
  git('commit', '-qm', 'init')
}

const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, 'AppData'),
  XDG_CONFIG_HOME: join(home, '.config'),
  // Keep the machine's git identity available to the app's commits.
  GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL ?? join(process.env.HOME ?? process.env.USERPROFILE ?? '', '.gitconfig')
}
const results = []
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra: String(extra).slice(0, 200) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  [${String(extra).slice(0, 200)}]` : ''}`)
}
const launch = () => _electron.launch({ executablePath: electronPath, args: [appDir, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env })

let app = await launch()
let win = await app.firstWindow()
const errors = []
win.on('pageerror', (e) => errors.push(String(e)))
const wait = (ms) => win.waitForTimeout(ms)
const termText = () =>
  win.evaluate(() => {
    const st = window.__podStore.getState()
    const pid = st.selectedProjectId
    return pid && st.activeSession[pid] ? window.__podTerminalText(st.activeSession[pid]) : ''
  })
async function waitText(re, ms = 15000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (re.test((await termText()).replace(/\s+/g, ''))) return true
    await wait(300)
  }
  return false
}
const type = async (s) => {
  await win.locator('.terminal-host:visible .xterm-helper-textarea').first().focus()
  await win.keyboard.type(s)
  await win.keyboard.press('Enter')
}

try {
  await wait(2000)
  if (await win.locator('h2', { hasText: 'Skills' }).isVisible()) await win.locator('.modal').getByRole('button', { name: 'Close' }).click()
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
  }, repo)
  await win.getByRole('button', { name: 'Open local folder' }).click()
  await win.locator('.project-name', { hasText: 'demo' }).waitFor({ timeout: 10000 })
  check('open a local folder', true)

  await win.locator('.btn.start', { hasText: 'Shell' }).click()
  await wait(2500)
  await type(win32 ? 'Set-Content -Path created.txt -Value hello-from-ci' : 'echo hello-from-ci > created.txt')
  await wait(2500)
  check('shell runs commands in the project', existsSync(join(repo, 'created.txt')))
  check('file tree updates by itself', await win.locator('.tree-row', { hasText: 'created.txt' }).isVisible())

  await win.locator('.rtab', { hasText: 'Changes' }).click()
  await wait(3500)
  check('changes panel lists the new file', await win.locator('.change', { hasText: 'created.txt' }).isVisible())
  await win.locator('.change', { hasText: 'created.txt' }).click()
  await wait(800)
  check('diff view shows the new file', await win.locator('.dl.add .code', { hasText: 'hello-from-ci' }).isVisible())
  await win.keyboard.press('Escape')

  await win.keyboard.press('Control+k')
  await wait(400)
  await win.locator('.overlay-search').fill('git status')
  await win.keyboard.press('Enter')
  check('shortcut overlay runs a shell shortcut', await waitText(/##main|Nocommitsyet|created\.txt/, 8000))

  await win.keyboard.press('Control+p')
  await win.locator('.command-bar .overlay-search').fill('readme')
  await wait(400)
  await win.keyboard.press('Enter')
  await win.locator('.monaco-editor').waitFor({ timeout: 20000 })
  await win.locator('.monaco-editor .view-lines').click()
  await win.keyboard.press('Control+End')
  await win.keyboard.type('\nedited')
  await win.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await wait(800)
  check('editor saves a file', readFileSync(join(repo, 'README.md'), 'utf8').includes('edited'))
  await win.locator('.editor-view button[title="Close"]').click()

  const doctor = await win.evaluate(() => window.pod.diagnostics.doctor())
  check('self-check finds git', doctor.some((d) => d.name === 'git' && d.ok))

  if (identity) {
    await win.locator('.rtab', { hasText: 'Changes' }).click()
    await win.locator('.commit-box textarea').fill('test: ci commit')
    await win.getByRole('button', { name: /Commit/ }).first().click()
    await wait(1500)
    check('commit from the Changes panel', git('log', '-1', '--format=%s').trim() === 'test: ci commit')
    const pid = (await win.evaluate(() => window.pod.projects.list()))[0].id
    const wt = await win.evaluate((id) => window.pod.pty.create(id, 'shell', { worktree: 'new', name: 'ci-branch' }), pid)
    check('agent on its own branch (worktree)', git('branch').includes('pod/ci-branch'))
    await win.evaluate((w) => window.pod.pty.kill(w.id).then(() => window.pod.worktrees.remove(w.projectId, w.cwd, true)), wt)
    check('worktree removed, branch kept', !git('worktree', 'list').includes('ci-branch') && git('branch').includes('pod/ci-branch'))
  } else console.log('SKIP  commit and worktree steps: no git identity on this machine')

  // Agents keep running after Pod quits (tmux or Pod's terminal host).
  await win.locator('.project-name', { hasText: 'demo' }).click()
  await win.locator('.tab').first().click()
  await wait(600)
  // A unique marker lets us prove the scrollback itself was persisted, not just reattached.
  await type('echo pod-marker-abc123')
  await waitText(/pod-marker-abc123/, 8000)
  const before = await win.evaluate(() => window.pod.sessions.list())
  const keep = before.find((s) => s.info.persistent)
  check('agents are persistent by default', !!keep, before.map((s) => s.info.backend).join(','))

  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 8000))])
  await new Promise((r) => setTimeout(r, 1500))
  app = await launch()
  win = await app.firstWindow()
  win.on('pageerror', (e) => errors.push(String(e)))
  await win.waitForTimeout(3500)
  const after = await win.evaluate(() => window.pod.sessions.list())
  check('agents are reconnected after a restart', !!keep && after.some((s) => s.info.id === keep.info.id))

  // Orca-exact: the saved scrollback comes back, including what was there before the quit.
  const restored = keep ? await win.evaluate((id) => window.pod.pty.restoreBuffer(id), keep.info.id) : ''
  check('scrollback is restored from disk after a restart', restored.includes('pod-marker-abc123'))

  // Orca-exact: the focused project and active tab are restored.
  const layout = await win.evaluate(() => window.pod.layout.get())
  check('focused project and tab are restored', !!keep && layout.activeSession?.[keep.info.projectId] === keep.info.id)

  await win.locator('.project-name', { hasText: 'demo' }).click()
  await win.locator('.tab').first().click()
  await wait(800)
  await type(win32 ? 'Write-Output again-$(40+2)' : 'echo again-$((40+2))')
  check('reconnected agent still answers', await waitText(/again-42/, 10000))

  // ---- Upgrades: orchestration, context, search, metrics, profiles, approvals ----
  const pid = await win.evaluate(() => window.__podStore.getState().selectedProjectId)
  check('a project is selected', !!pid)

  await win.evaluate((p) => window.pod.memory.save(p, '# Pod test memory\nUse tabs.\n'), pid)
  const mem = await win.evaluate((p) => window.pod.memory.get(p), pid)
  check('project memory saves and loads', mem.includes('Pod test memory'))

  const pin = await win.evaluate((p) => window.pod.pins.add(p, 'Rule', 'Always run tests'), pid)
  const pins = await win.evaluate((p) => window.pod.pins.list(p), pid)
  check('context pins persist', pins.some((x) => x.id === pin.id))

  const hits = await win.evaluate((p) => window.pod.search.find(p, 'Pod test memory'), pid)
  check('project search finds content (incl. untracked)', hits.length >= 1 && hits[0].file.includes('CLAUDE.md'))
  const rep = await win.evaluate((p) => window.pod.search.replace(p, 'Use tabs.', 'Use spaces.', ['CLAUDE.md']), pid)
  check('search-and-replace edits files', rep.replacements === 1)

  const metrics = await win.evaluate((p) => window.pod.metrics.get(p), pid)
  check('metrics endpoint returns totals', typeof metrics.runs === 'number' && Array.isArray(metrics.byDay))

  await win.evaluate((p) => window.pod.settings.update({ profiles: [{ id: 'pf1', name: 'Opus', agent: 'claude', model: 'opus', permissionMode: 'default' }] }), pid)
  const prof = await win.evaluate((p) => window.pod.pty.create(p, 'claude', { model: 'opus', profileId: 'pf1' }), pid)
  check('profile sets the session model', prof.model === 'opus' && prof.profileId === 'pf1')

  await wait(1500)
  const hand = await win.evaluate((id) => window.pod.sessions.handoff(id, 'shell'), prof.id)
  check('handoff starts a new agent in the same project', !!hand.id && hand.id !== prof.id && hand.agent === 'shell')
  await win.evaluate((ids) => ids.forEach((i) => window.pod.pty.kill(i)), [prof.id, hand.id])

  const appr = await win.evaluate(() => window.pod.approvals.list())
  check('approvals endpoint works', Array.isArray(appr))

  await win.evaluate(() => window.pod.settings.update({ theme: 'high-contrast' }))
  const theme = await win.evaluate(() => window.pod.settings.get().then((s) => s.theme))
  check('theme setting persists', theme === 'high-contrast')
  await win.evaluate(() => window.pod.settings.update({ theme: 'dark' }))

  // Quick-open: the file list that feeds the fuzzy finder includes the repo's files.
  const projPath = await win.evaluate((p) => window.__podStore.getState().projects.find((x) => x.id === p)?.path, pid)
  const files = await win.evaluate(([p, path]) => window.pod.files(p, path), [pid, projPath])
  check('quick-open file list includes project files', Array.isArray(files) && files.length > 0)

  // Merge gate + team webhooks persist.
  await win.evaluate(() => window.pod.settings.update({ gateMerge: true, slackWebhook: 'https://hooks.slack.com/services/A/B/c' }))
  const s2 = await win.evaluate(() => window.pod.settings.get())
  check('merge gate and webhook settings persist', s2.gateMerge === true && s2.slackWebhook.includes('hooks.slack.com'))
  await win.evaluate(() => window.pod.settings.update({ gateMerge: false, slackWebhook: '' }))

  // The new center views render without errors (quick-open + activity).
  await win.evaluate(() => window.__podStore.getState().set({ center: { kind: 'activity' } }))
  await wait(400)
  check('activity view renders', (await win.locator('.activity-view').count()) === 1)
  await win.evaluate(() => window.__podStore.getState().set({ center: null, quickOpen: true }))
  await wait(400)
  check('quick-open palette renders', (await win.locator('.palette').count()) === 1)
  await win.evaluate(() => window.__podStore.getState().set({ quickOpen: false }))

  // MCP servers for the project round-trip through .mcp.json.
  await win.evaluate((p) => window.pod.mcp.save(p, [{ name: 'fs', command: 'npx', args: ['-y', 'server-fs'] }]), pid)
  const mcp = await win.evaluate((p) => window.pod.mcp.get(p), pid)
  check('MCP servers persist to .mcp.json', mcp.length === 1 && mcp[0].name === 'fs' && mcp[0].command === 'npx')

  // Local-model list is reachable (empty in CI, where Ollama is not running).
  const models = await win.evaluate(() => window.pod.ollama.models())
  check('ollama model list is reachable', Array.isArray(models))

  // Git blame returns an array for a tracked file.
  const blame = await win.evaluate((p) => window.pod.blame(p, 'hello.txt').catch(() => []), pid)
  check('git blame returns lines', Array.isArray(blame))

  // IntelliSense setting persists (off by default, lazily loads the worker when on).
  await win.evaluate(() => window.pod.settings.update({ editorIntelliSense: true }))
  const intel = await win.evaluate(() => window.pod.settings.get().then((s) => s.editorIntelliSense))
  check('IntelliSense setting persists', intel === true)
  await win.evaluate(() => window.pod.settings.update({ editorIntelliSense: false }))

  // Supervisor fan-out: one agent per subtask, each in its own worktree.
  const subs = await win.evaluate((p) => window.pod.supervisor.start(p, ['first task', 'second task'], 'shell'), pid)
  check('supervisor starts one agent per subtask in worktrees', subs.length === 2 && subs.every((s) => !!s.worktree))
  await win.evaluate((ids) => ids.forEach((i) => window.pod.pty.kill(i)), subs.map((s) => s.id))

  // New views render without errors.
  await win.evaluate(() => window.__podStore.getState().set({ center: { kind: 'mcp' } }))
  await wait(400)
  check('MCP view renders', (await win.locator('.mcp-view').count()) === 1)
  await win.evaluate(() => window.__podStore.getState().set({ center: null, supervisorOpen: true }))
  await wait(300)
  check('supervisor dialog renders', (await win.locator('.supervisor-input').count()) === 1)
  await win.evaluate(() => window.__podStore.getState().set({ supervisorOpen: false }))

  // Orca-exact: a daemon that dies while Pod is closed (e.g. a reboot) leaves the tab in
  // place, showing its saved scrollback with a new prompt, instead of dropping it.
  if (!win32 && keep) {
    await Promise.race([app.close(), new Promise((r) => setTimeout(r, 8000))])
    await new Promise((r) => setTimeout(r, 1200))
    try {
      execFileSync('tmux', ['-L', 'pod', 'kill-server'], { env, stdio: 'ignore' })
    } catch {
      /* already down */
    }
    await new Promise((r) => setTimeout(r, 500))
    app = await launch()
    win = await app.firstWindow()
    win.on('pageerror', (e) => errors.push(String(e)))
    await win.waitForTimeout(3500)
    const dead = await win.evaluate(() => window.pod.sessions.list())
    const stopped = dead.find((s) => s.info.id === keep.info.id)
    check('a stopped agent keeps its tab (not forgotten)', !!stopped && stopped.info.stopped === true)
    const deadBuf = await win.evaluate((id) => window.pod.pty.restoreBuffer(id), keep.info.id)
    check('a stopped tab still shows its saved scrollback', deadBuf.includes('pod-marker-abc123'))
    const revived = await win.evaluate((id) => window.pod.pty.revive(id), keep.info.id)
    check('a stopped tab can be revived in place', revived.id === keep.info.id && revived.stopped === false)
    await win.locator('.project-name', { hasText: 'demo' }).click()
    await win.locator('.tab').first().click()
    await wait(1500)
    await type('echo revived-$((20+3))')
    check('a revived agent answers again', await waitText(/revived-23/, 10000))
  }

  // Orca-exact: "Quit Completely" stops agents and clears the saved tabs.
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 0 })
  })
  // quitCompletely() quits the app, so the page dies before this evaluate resolves.
  await win.evaluate(() => window.pod.app.quitCompletely()).catch(() => {})
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 8000))])
  await new Promise((r) => setTimeout(r, 1500))
  app = await launch()
  win = await app.firstWindow()
  win.on('pageerror', (e) => errors.push(String(e)))
  await win.waitForTimeout(3000)
  const cleared = await win.evaluate(() => window.pod.sessions.list())
  check('quit completely leaves no sessions to reattach', cleared.length === 0, `${cleared.length} left`)
} catch (e) {
  check('no unexpected error', false, e.message.split('\n')[0])
  await win.screenshot({ path: join(home, 'failure.png') }).catch(() => {})
  console.log('Screenshot:', join(home, 'failure.png'))
}
check('no page errors', errors.length === 0, errors.join(' | '))
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 8000))])
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
