import { execFile } from 'node:child_process'
import type { AppSettings, DoctorResult } from '@shared/types'

function run(cmd: string, args: string[], timeout = 8000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: `${stdout}${stderr}`.trim().split('\n')[0] ?? '' })
    )
  })
}

/** Checks the tools Lorca relies on. Each check is independent and never throws. */
export async function runDoctor(
  settings: AppSettings,
  extra: { hookRoundTrip(): Promise<boolean>; azure(): Promise<string>; backend: string }
): Promise<DoctorResult[]> {
  const out: DoctorResult[] = []
  const git = await run('git', ['--version'])
  out.push({ name: 'git', ok: git.ok, detail: git.ok ? git.out : 'Not found on PATH. Lorca needs git.' })
  const ident = await run('git', ['config', 'user.email'])
  out.push({
    name: 'git identity',
    ok: ident.ok && !!ident.out,
    detail: ident.ok && ident.out ? ident.out : 'No user.email configured; commits will fail until you set one.'
  })

  for (const [key, agent] of Object.entries(settings.agents)) {
    const bin = agent.command.trim().split(/\s+/)[0]
    if (!bin) continue
    const v = await run(bin, ['--version'])
    out.push({ name: `agent: ${agent.label}`, ok: v.ok, optional: key !== settings.defaultAgent, detail: v.ok ? v.out : `"${bin}" did not run. Install it or fix the command in Settings → Agents.` })
  }

  const hooks = Object.values(settings.agents).some((a) => a.hooks === 'claude')
  if (hooks) {
    const curl = await run('curl', ['--version'])
    out.push({ name: 'curl (Claude Code hooks)', ok: curl.ok, detail: curl.ok ? curl.out : 'Not found; Claude Code status falls back to guessing.' })
    const rt = await extra.hookRoundTrip().catch(() => false)
    out.push({ name: 'hook endpoint', ok: rt, detail: rt ? 'Reachable from a shell.' : 'A test hook did not reach Lorca.' })
  }

  out.push({ name: 'agents survive restarts', ok: extra.backend !== 'none', optional: true, detail: extra.backend === 'none' ? 'Off (Settings → General).' : `Using ${extra.backend === 'tmux' ? 'tmux' : "Lorca's terminal host"}.` })

  const gh = await run('gh', ['auth', 'status'])
  out.push({ name: 'GitHub CLI', ok: gh.ok, optional: true, detail: gh.ok ? 'Signed in.' : 'Not installed or not signed in (needed for GitHub issues, PRs and reviews).' })

  if (settings.azure.orgUrl || settings.azure.hasToken) {
    const az = await extra.azure().then((m) => ({ ok: true, m })).catch((e) => ({ ok: false, m: (e as Error).message }))
    out.push({ name: 'Azure DevOps', ok: az.ok, optional: true, detail: az.m })
  }

  const docker = await run(settings.dockerCommand, ['version', '--format', '{{.Server.Version}}'])
  out.push({ name: 'Docker (containers)', ok: docker.ok, optional: true, detail: docker.ok ? `Server ${docker.out}` : 'Not available; agents run directly on this machine.' })
  return out
}
