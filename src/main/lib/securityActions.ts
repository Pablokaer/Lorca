import type { SecurityAction } from '@shared/types'

/**
 * Built-in security-review actions. Each runs in one agent session on the project, so the
 * agent keeps what it found across steps. Static actions read the project's own code,
 * dependencies and config; the dynamic action probes a running target the user owns.
 * {{reportPath}} is replaced with the report file, {{target}} with the dynamic target.
 */
export const DEFAULT_SECURITY_ACTIONS: SecurityAction[] = [
  {
    id: 'deps',
    label: 'Dependencies',
    description: 'Known-vulnerable packages, with the fixed versions.',
    kind: 'static',
    builtin: true,
    steps: [{ label: 'Dependency audit', skill: 'dep-audit' }]
  },
  {
    id: 'sast',
    label: 'Static code analysis',
    description: 'Injection, unsafe calls, path traversal, weak crypto, and more.',
    kind: 'static',
    builtin: true,
    steps: [{ label: 'Static analysis', skill: 'sast-scan' }]
  },
  {
    id: 'secrets',
    label: 'Secrets',
    description: 'Keys, tokens and passwords in the code and its history.',
    kind: 'static',
    builtin: true,
    steps: [{ label: 'Secret scan', skill: 'secret-scan' }]
  },
  {
    id: 'config',
    label: 'Config & infrastructure',
    description: 'Dockerfiles, CI, Kubernetes and Terraform settings.',
    kind: 'static',
    builtin: true,
    steps: [{ label: 'Config & IaC scan', skill: 'iac-scan' }]
  },
  {
    id: 'full',
    label: 'Full security review',
    description: 'Runs every static check above and writes one combined report. This is the one-click review.',
    kind: 'static',
    builtin: true,
    steps: [
      { label: 'Code review (OWASP)', skill: 'security-check', prompt: 'full' },
      { label: 'Dependencies', skill: 'dep-audit' },
      { label: 'Static analysis', skill: 'sast-scan' },
      { label: 'Secrets', skill: 'secret-scan' },
      { label: 'Config & IaC', skill: 'iac-scan' },
      {
        label: 'Write the report',
        prompt:
          'Compile everything you found in this session into one security report at {{reportPath}}. Group findings by severity (critical first), each with file:line, why it matters, and the fix. Start with a short summary and a one-line verdict: safe / fix before release / do not release. Create the folder if needed. Do not change any other file.'
      }
    ]
  },
  {
    id: 'dynamic',
    label: 'Dynamic scan (target you own)',
    description: 'Probes a running app for common web weaknesses. Only against a target you are authorized to test.',
    kind: 'dynamic',
    builtin: true,
    steps: [{ label: 'Dynamic scan', skill: 'dynamic-scan' }]
  }
]
