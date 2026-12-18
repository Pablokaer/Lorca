#!/usr/bin/env bash
# PreToolUse hook for the Bash tool.
# Blocks `git commit` / `git push` unless the target project's checks pass.
# Stack is auto-detected from the current working directory.
#   exit 0 -> allow;  exit 2 -> block (stderr shown back to Claude).
# NOTE: confirm the stdin schema at https://code.claude.com/docs/en/hooks
set -uo pipefail

# Resolved before anything else: $BASH_SOURCE is only meaningful against the directory
# this hook was started from, while the stack detection further down reads the cwd.
# ($0 as the fallback keeps `set -u` from aborting with exit 1, which Claude Code treats as
#  a non-blocking error -- i.e. the one way this script could still fail open.)
hook_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]:-$0}")" && pwd)"
repo_root="$(cd -- "$hook_dir/../.." && pwd)"

payload="$(cat)"

# The command comes out of a real JSON parser, always -- see extract_command.py for the
# regex this replaced and why it silently disabled the gate. Anything that stops us from
# reading the payload is a block, never an allow: this hook is the only thing that runs
# the tests before a commit or a push, so "I could not tell" must not mean "go ahead".
if ! cmd="$(printf '%s' "$payload" | "$repo_root/scripts/py" "$hook_dir/extract_command.py")"; then
  echo "Blocked: pre-push-check.sh could not read its hook payload (see the error above)," >&2
  echo "so it cannot tell whether this is a commit/push. Failing closed on purpose." >&2
  exit 2
fi

# Only gate commits/pushes.
printf '%s' "$cmd" | grep -qE 'git[[:space:]]+(commit|push)' || { echo '{"decision":"allow"}'; exit 0; }

run() { echo ">> $*" >&2; "$@" >/dev/null 2>&1; }

if ls *.sln *.csproj >/dev/null 2>&1 || find . -maxdepth 2 -name '*.csproj' | grep -q .; then
  run dotnet test --nologo -v q || { echo "Blocked: .NET tests must pass before commit/push." >&2; exit 2; }
elif [ -f package.json ]; then
  if grep -q '"test"' package.json; then
    run npm test || { echo "Blocked: npm test must pass before commit/push." >&2; exit 2; }
  fi
elif [ -f pyproject.toml ] || [ -f requirements.txt ]; then
  if command -v pytest >/dev/null 2>&1; then
    run pytest -q || { echo "Blocked: pytest must pass before commit/push." >&2; exit 2; }
  fi
fi
# Static sites / unknown stacks: nothing to gate.
exit 0
