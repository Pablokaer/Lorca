# ado-watch.ps1
# Continuous worker: keeps asking Azure DevOps whether there is a workable item and runs
# `claude -p "/next-issue"` locally in the project folder. When the run finishes (PR
# opened), it looks for the next item right away — the loop never ends. No webhook, no
# tunnel: pure polling.
#
# Run:
#   1) Put the credentials in the .env at the project root:
#          ADO_PAT=xxxxx
#          ADO_ORG=finperiti
#          ADO_PROJECT=employees
#   2) Windows: powershell -ExecutionPolicy Bypass -File .\.claude\commands\ado-watch.ps1
#      macOS:   pwsh -File ./.claude/commands/ado-watch.ps1
#   Ctrl+C to stop.
#
# No state file: /next-issue claims the item it picks up (ai-ready -> ai-working), so an
# item already worked simply stops showing up in the queue.

param(
    [int]$PollSeconds = 30,      # wait between checks when there is nothing to do
    [int]$MaxStalls   = 10,      # same item N times in a row => back off
    [int]$StallBackoff = 300,    # seconds to wait after stalling
    [switch]$DryRun,             # only shows what it would do (doesn't call Claude)
    [string]$ModelProfile = ""   # balanced | economy | max | cli-default; skips the menu
)
# Models: -ModelProfile picks the tiers for the whole worker (session + subagents).
# Started from a terminal without it, you get the profile menu; with no console (Task
# Scheduler) it falls back to Balanced silently. See model-select.ps1.

# ----------------------- CONFIG -----------------------
# From this script's own location (.claude/commands/ -> two levels up), so any clone works,
# on Windows and on macOS alike. Never hardcode a drive letter here.
$ProjectDir   = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$EnvFile      = Join-Path $ProjectDir ".env"
$ClaudeCmd    = "claude"
$ClaudeFlags  = @("--dangerously-skip-permissions")   # full permissions, no prompt.
                                                      # Swap for @("--allowedTools", "...")
                                                      # to go back to restricted mode.
# ------------------------------------------------------

. (Join-Path $PSScriptRoot 'python-resolve.ps1')
. (Join-Path $PSScriptRoot 'claude-stream.ps1')
. (Join-Path $PSScriptRoot 'model-select.ps1')

function Import-DotEnv($path) {
    if (-not (Test-Path $path)) { return }
    foreach ($line in (Get-Content $path)) {
        if ($line -match '^\s*#') { continue }
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$') {
            $name = $matches[1]
            $value = $matches[2].Trim('"').Trim("'")
            if (-not [Environment]::GetEnvironmentVariable($name)) {
                Set-Item -Path "env:$name" -Value $value
            }
        }
    }
}

Import-DotEnv $EnvFile
# ADO_PROJECTS (the list of projects the loop may act in) can stand in for ADO_PROJECT:
# ado.py derives the primary from the first entry.
$missing = @('ADO_PAT','ADO_ORG') | Where-Object { -not (Get-Item "env:$_" -ErrorAction SilentlyContinue) }
if (-not $env:ADO_PROJECT -and -not $env:ADO_PROJECTS) { $missing += 'ADO_PROJECT (or ADO_PROJECTS)' }
if ($missing) {
    Write-Error "Missing variables: $($missing -join ', '). Put them in $EnvFile (see .env.example)."
    exit 1
}

function Write-Log($msg, $color = "Gray") {
    Write-Host "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $msg" -ForegroundColor $color
}

function Get-NextCandidate {
    # --peek: same selection as /next-issue, but WITHOUT claiming (the run does the claiming).
    $raw = & (Get-PythonCmd) scripts/ado.py next --peek 2>$null
    if ($LASTEXITCODE -ne 0) { throw "ado.py next --peek failed (exit $LASTEXITCODE)." }
    $line = (@($raw) | Where-Object { $_ } | Select-Object -Last 1)
    if (-not $line -or $line.Trim() -eq "NONE") { return $null }
    return ($line | ConvertFrom-Json)
}

# ---- which models this worker runs on (asked ONCE, before the first poll) ----
try {
    $ModelPlan = Select-ModelProfile -Requested $ModelProfile `
                                     -NonInteractive:(-not [Environment]::UserInteractive)
} catch {
    Write-Error $_.Exception.Message
    exit 1
}
Set-ModelProfile $ModelPlan
$ClaudeFlags += (Get-ModelFlags $ModelPlan)
Write-Log ("Models: profile '{0}' (session: {1})." -f $ModelPlan.Name,
           $(if ($ModelPlan.Session) { $ModelPlan.Session } else { "CLI default" })) "Cyan"

Write-Log "Worker started. Project '$env:ADO_PROJECT'. Idle poll every $PollSeconds s. Ctrl+C to stop." "Cyan"

$prevIdentifier = ""
$stalls         = 0

Push-Location $ProjectDir
try {
    while ($true) {
        $next = $null
        try {
            $next = Get-NextCandidate
        } catch {
            Write-Warning "Polling error: $($_.Exception.Message)"
            Start-Sleep -Seconds $PollSeconds
            continue
        }

        if (-not $next) {
            Write-Log "Nothing ready. Sleeping $PollSeconds s."
            $prevIdentifier = ""
            $stalls = 0
            Start-Sleep -Seconds $PollSeconds
            continue
        }

        # If the same item shows up again, the previous run didn't claim it (crash, auth
        # error, blocked repo). Back off instead of hammering Claude on the same item.
        if ($next.identifier -eq $prevIdentifier) {
            $stalls++
            if ($stalls -ge $MaxStalls) {
                Write-Warning "No item was claimed in the last $stalls run(s) (queue stuck on $($next.identifier)). Backing off for $StallBackoff s."
                $stalls = 0
                Start-Sleep -Seconds $StallBackoff
                continue
            }
        } else {
            $stalls = 0
        }
        $prevIdentifier = $next.identifier

        Write-Log "Next: $($next.identifier) - $($next.title) -> $($next.repo_url)" "Green"

        if ($DryRun) {
            Write-Log "[DRY RUN] would run: $ClaudeCmd -p ""/next-issue"" $($ClaudeFlags -join ' ') (in $ProjectDir)" "Yellow"
            Start-Sleep -Seconds $PollSeconds
            continue
        }

        try {
            $code = Invoke-ClaudeStreaming -Prompt "/next-issue" -ClaudeCmd $ClaudeCmd -ExtraFlags $ClaudeFlags
        } catch {
            $code = -1
            Write-Warning "Claude run failed: $($_.Exception.Message)"
        }

        if ($code -eq 0) {
            Write-Log "Run finished (exit 0). Looking for the next item..." "Green"
        } else {
            Write-Warning "Run finished with exit code $code. Continuing."
        }
        # No sleep here on purpose: one item is done, go straight to the next.
    }
} finally {
    Pop-Location
    # .claude/agents/*.md is committed - never leave this worker's tiers behind in it.
    [void](Restore-ModelProfile)
}
