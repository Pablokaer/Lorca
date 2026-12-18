export interface ContainerSpec {
  docker: string
  image: string
  sessionId: string
  cwd: string
  /** Main repository (worktrees point into its .git folder). */
  repo: string
  home: string
  /** Extra files the agent command refers to (e.g. the hooks settings file), mounted read-only. */
  files: string[]
  command: string
  linux: boolean
}

const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * docker run line that runs an agent in a container with the project mounted at the same
 * path, so git worktrees and file paths stay valid. Agent credentials (~/.claude) are mounted
 * so the agent stays signed in. Host networking (Linux only) lets hooks reach Lorca.
 */
export function containerCommand(c: ContainerSpec): string {
  const mounts = new Set([c.cwd, c.repo])
  const args = [
    c.docker,
    'run --rm -it',
    `--name pod-${c.sessionId.slice(0, 8)}`,
    ...[...mounts].map((m) => `-v ${q(`${m}:${m}`)}`),
    `-v ${q(`${c.home}/.claude:/root/.claude`)}`,
    `-v ${q(`${c.home}/.claude.json:/root/.claude.json`)}`,
    ...c.files.map((f) => `-v ${q(`${f}:${f}:ro`)}`),
    `-w ${q(c.cwd)}`,
    `-e POD_SESSION_ID=${c.sessionId}`,
    '-e HOME=/root',
    ...(c.linux ? ['--network host', `-v ${q(`${c.home}/.pod:/root/.pod:ro`)}`] : []),
    q(c.image),
    c.command
  ]
  return args.join(' ')
}
