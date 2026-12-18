# hunter-watch.ps1
# Local runner for the bug hunter. A slash command like /hunt-bugs does nothing on its own —
# someone has to invoke `claude -p "/hunt-bugs <repo>"`. This script is that someone: it
# enumerates the project's Azure Repos (`ado.py repos --all`; with -WatchedOnly, only the
# ones mapped in ado-repo-map.json) and runs one hunt per repo, sleeps and repeats. Each
# finding is filed against the repo it was found in.
#
# Run:
#   1) Put ADO_PAT / ADO_ORG / ADO_PROJECT in the project's .env (see .env.example)
#   2) Windows: powershell -ExecutionPolicy Bypass -File .\.claude\commands\hunter-watch.ps1
#      macOS:   pwsh -File ./.claude/commands/hunter-watch.ps1
#   Ctrl+C to stop. (Or run it once with -Once and let Task Scheduler call it.)
#
# Models: -ModelProfile picks the tiers for the whole run (session + subagents). Started
# from a terminal without it, you get the profile menu; under Task Scheduler (no console)
# it falls back to Balanced silently. See model-select.ps1.

param(
    [string[]]$Repo = @(),         # only these repos (URL or name); default: all of them
    [switch]$Once,                 # hunts each repo once and exits
    [switch]$WatchedOnly,          # only ado-repo-map.json's repos (default: every repo)
    [int]$IntervalHours = 24,      # in loop mode: hours between full sweeps
    [string]$ModelProfile = ""     # balanced | economy | max | cli-default; skips the menu
)

# ----------------------- CONFIG -----------------------
# From this script's own location (.claude/commands/ -> two levels up), so any clone works,
# on Windows and on macOS alike. Never hardcode a drive letter here.
$ProjectDir  = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$EnvFile     = Join-Path $ProjectDir ".env"
$ClaudeCmd   = "claude"
$ClaudeFlags = @("--dangerously-skip-permissions")   # swap for --allowedTools to restrict
$DryRun      = $false
# ------------------------------------------------------

# Live progress in the terminal instead of silence until the task finishes.
. (Join-Path $PSScriptRoot 'python-resolve.ps1')
. (Join-Path $PSScriptRoot 'claude-stream.ps1')
. (Join-Path $PSScriptRoot 'repo-select.ps1')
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

function Invoke-Sweep {
    Push-Location $ProjectDir
    try {
        # No interactive menu here on purpose: this script is meant for Task Scheduler.
        # Narrow it with -Repo when you want a subset (cycle.ps1 has the menu).
        $available = Get-AdoRepos -AllRepos:(-not $WatchedOnly)
        if (-not $available -or $available.Count -eq 0) {
            Write-Log "No repo found (check ADO_PROJECT / ado-repo-map.json)." "Yellow"
            return
        }
        $selected = Select-AdoRepos -Available $available -Requested $Repo -All
        Set-LoopRepoScope $selected
        $repos = @($selected | ForEach-Object { $_.repo_url })
        Write-Log "Hunting in $($repos.Count) repo(s)." "Cyan"
        foreach ($repo in $repos) {
            if (-not $repo) { continue }
            Write-Log "-> /hunt-bugs $repo" "Green"
            if ($DryRun) {
                Write-Log "[DRY RUN] would run: $ClaudeCmd -p ""/hunt-bugs $repo"" $($ClaudeFlags -join ' ')" "Yellow"
                continue
            }
            $code = Invoke-ClaudeStreaming -Prompt "/hunt-bugs $repo" -ClaudeCmd $ClaudeCmd -ExtraFlags $ClaudeFlags
            if ($code -ne 0) { Write-Warning "Hunt on $repo exited $code." }
        }
    } catch {
        Write-Warning "Sweep failed: $($_.Exception.Message)"
    } finally {
        Pop-Location
    }
}

# ---- which models this run hunts with (asked ONCE, before the first sweep) ----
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

Write-Log "Bug hunter started. $(if ($Once) { 'single sweep' } else { "sweep every $IntervalHours h" }). Ctrl+C to stop." "Cyan"
try {
    do {
        Invoke-Sweep
        if ($Once) { break }
        Write-Log "Sweep done. Sleeping $IntervalHours h." "Gray"
        Start-Sleep -Seconds ($IntervalHours * 3600)
    } while ($true)
} finally {
    # .claude/agents/*.md is committed - never leave this run's tiers behind in it.
    [void](Restore-ModelProfile)
}
