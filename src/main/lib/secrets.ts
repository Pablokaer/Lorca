import type { SecretFinding } from '@shared/types'

interface Rule {
  name: string
  re: RegExp
  /** Strong: almost never a false positive, so pushes are blocked. */
  strong: boolean
}

export const SECRET_RULES: Rule[] = [
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/, strong: true },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, strong: true },
  { name: 'GitHub fine-grained token', re: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/, strong: true },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, strong: true },
  { name: 'Stripe live key', re: /\b[sr]k_live_[0-9a-zA-Z]{24,}\b/, strong: true },
  { name: 'Private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, strong: true },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/, strong: true },
  { name: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/, strong: true },
  { name: 'OpenAI API key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/, strong: true },
  { name: 'Azure storage key', re: /AccountKey=[A-Za-z0-9+/]{80,}={0,2}/, strong: true },
  {
    name: 'Possible password or key',
    re: /(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i,
    strong: false
  }
]

function mask(s: string): string {
  if (s.length <= 10) return s.slice(0, 2) + '…'
  return `${s.slice(0, 6)}…${s.slice(-3)}`
}

/** Scans the added lines of a unified diff. */
export function scanDiff(diff: string): SecretFinding[] {
  const out: SecretFinding[] = []
  let file: string | undefined
  let line = 0
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      file = raw.slice(4).replace(/^b\//, '')
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw)
    if (hunk) {
      line = Number(hunk[1])
      continue
    }
    if (raw.startsWith('+')) {
      out.push(...scanLine(raw.slice(1), file, line))
      line++
    } else if (!raw.startsWith('-')) line++
  }
  return out
}

export function scanLine(text: string, file?: string, line?: number): SecretFinding[] {
  const found: SecretFinding[] = []
  for (const r of SECRET_RULES) {
    const m = r.re.exec(text)
    if (m) found.push({ rule: r.name, file, line, preview: mask(m[0]), strong: r.strong })
  }
  // A strong match on a line makes the weak "possible password" match redundant.
  return found.some((f) => f.strong) ? found.filter((f) => f.strong) : found
}

/**
 * POSIX sh pre-push hook that blocks pushes adding strong secrets. Worktrees share the
 * repository's hooks, so it also covers agents that push with git directly.
 * Set POD_SKIP_SECRET_CHECK=1 to push anyway.
 */
export function prePushHook(): string {
  const strong = SECRET_RULES.filter((r) => r.strong)
    .map((r) => r.re.source.replace(/\\b/g, '').replace(/\\s/g, '[[:space:]]').replace(/\(\?:/g, '('))
    .join('|')
  return `#!/bin/sh
# Installed by Lorca: blocks pushes that add secrets. Bypass once: POD_SKIP_SECRET_CHECK=1 git push
[ "$POD_SKIP_SECRET_CHECK" = "1" ] && exit 0
zero=0000000000000000000000000000000000000000
status=0
while read local_ref local_sha remote_ref remote_sha; do
  [ "$local_sha" = "$zero" ] && continue
  if [ "$remote_sha" = "$zero" ]; then
    diff=$(git log -p --format= "$local_sha" --not --remotes 2>/dev/null)
  else
    diff=$(git diff "$remote_sha" "$local_sha" 2>/dev/null)
  fi
  hits=$(printf '%s\\n' "$diff" | grep -E '^\\+' | grep -nE '${strong.replace(/'/g, "'\\''")}' | head -5)
  if [ -n "$hits" ]; then
    echo "Lorca secret check: $remote_ref would add what looks like a secret:" >&2
    printf '%s\\n' "$hits" | cut -c1-120 >&2
    status=1
  fi
done
[ $status -ne 0 ] && echo "Remove it (and rotate it if it was real), or push anyway with POD_SKIP_SECRET_CHECK=1." >&2
exit $status
`
}
