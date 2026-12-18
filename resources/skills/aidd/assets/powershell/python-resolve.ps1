# python-resolve.ps1
# Shared helper: WHICH Python runs scripts/ado.py.
#
# Neither interpreter name is portable. macOS has no `python` (removed in 12.3; it ships
# `python3`), and a stock Windows install has no `python3` (it ships `python` and the `py`
# launcher). Hardcoding either name breaks the loop on the other platform, so every
# PowerShell call site asks this helper instead:
#
#     . (Join-Path $PSScriptRoot 'python-resolve.ps1')
#     $out = & (Get-PythonCmd) scripts/ado.py next --peek
#
# The shell side of the repo has its own resolver with the same rule (scripts/py), because
# PowerShell on Windows cannot execute an extensionless shell script and bash cannot be
# assumed the other way around. Keep the two in step.

function Get-PythonCmd {
    # Name of a working Python 3 on PATH. Resolved once per session and cached: the probe
    # below starts an interpreter, and the runners call this on every pass.
    #
    # PYTHON_CMD in the environment wins, for a machine where the interpreter is somewhere
    # unusual (a venv, pyenv, a full path).
    if ($script:ResolvedPythonCmd) { return $script:ResolvedPythonCmd }

    $candidates = @()
    if ($env:PYTHON_CMD) { $candidates += $env:PYTHON_CMD }
    $candidates += @('python3', 'python', 'py')

    foreach ($c in $candidates) {
        if (-not (Get-Command $c -ErrorAction SilentlyContinue)) { continue }
        # Only accept an interpreter that actually RUNS: on Windows `python3` can exist as
        # the Microsoft Store stub, which resolves on PATH and then fails at startup, and
        # `python` can be a 2.x left over from an old install.
        $probe = & $c -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" 2>$null
        if ($LASTEXITCODE -eq 0) {
            $script:ResolvedPythonCmd = $c
            return $c
        }
    }
    throw ("No Python 3.8+ interpreter found (tried: {0}). Install Python 3 and put it on " +
           "PATH - macOS 'brew install python', Windows python.org - or set PYTHON_CMD." -f
           ($candidates -join ', '))
}

function Invoke-Ado {
    # `scripts/ado.py` with the resolved interpreter. Returns its output lines; the caller
    # reads $LASTEXITCODE as usual, so this is a drop-in for `& python scripts/ado.py ...`.
    # Must run from the repository root (like every ado.py call in this repo).
    param([Parameter(ValueFromRemainingArguments = $true)][string[]]$AdoArgs)
    & (Get-PythonCmd) "scripts/ado.py" @AdoArgs
}
