# project-select.ps1
# Shared helper: the FIRST menu of a session - which Azure DevOps project(s) it acts in.
#
# The loop used to be pinned to a single project: ADO_PROJECT in .env, one board, one set of
# repos. Setup now records every project the AI may work in (ADO_PROJECTS), and this menu
# narrows that list down to the ones a given session should touch. The answer is exported as
# LOOP_PROJECTS, which ado.py reads on every command - so the queue (next/poll/list), the
# repo list, the PR triage and the hunter's filings all cover exactly the projects you
# picked, including the ado.py calls the subagents make on their own.
#
# It sits BEFORE the repo menu because it decides what that menu can even show: the repo
# list is the union of the selected projects' repositories, each row saying which project it
# belongs to (two projects can hold a repo of the same name).
#
# Dot-source it from a script in this folder:
#     . (Join-Path $PSScriptRoot 'project-select.ps1')
# then:
#     $projects = Get-AdoProjects
#     $projects = Select-AdoProjects -Available $projects -Requested $Project -All:$AllProjects
#     Set-LoopProjectScope $projects

if (-not (Get-Command Get-PythonCmd -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot 'python-resolve.ps1')
}
if (-not (Get-Command New-MenuBack -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot 'menu-common.ps1')
}

function Get-AdoProjects {
    # Objects with .name / .repos / .ai_ready / .primary / .exists, one per configured
    # project (ADO_PROJECTS, else the single ADO_PROJECT).
    param([switch]$WithQueue = $true)
    $cmdArgs = @("scripts/ado.py", "projects")
    if ($WithQueue) { $cmdArgs += "--with-queue" }
    $raw = & (Get-PythonCmd) @cmdArgs
    if ($LASTEXITCODE -ne 0) { Write-Warning "ado.py projects failed."; return @() }
    try { return @(($raw -join "`n") | ConvertFrom-Json) }
    catch { Write-Warning "ado.py projects returned invalid JSON."; return @() }
}

function Resolve-ProjectRequest {
    # Matches what the user typed (-Project) against the configured projects, case
    # insensitively. An unmatched value is an error, not a silent drop: running a session
    # against the wrong board is worse than not running it.
    param([array]$Available, [string[]]$Requested)
    $picked = @()
    foreach ($want in $Requested) {
        foreach ($one in ($want -split '[;,]')) {
            $w = $one.Trim()
            if (-not $w) { continue }
            $hit = $Available | Where-Object { $_.name -ieq $w }
            if (-not $hit) {
                $names = ($Available | ForEach-Object { $_.name }) -join ', '
                throw ("-Project '$w' is not one of the projects this loop is set up for. " +
                       "Available: $names. Add it with setup.ps1 (ADO_PROJECTS in .env).")
            }
            $picked += @($hit)[0]
        }
    }
    return @($picked | Sort-Object name -Unique)
}

function Show-AdoProjects {
    param([array]$Available)
    Write-Host ""
    Write-Host "  Which project(s) should this session work on?" -ForegroundColor Cyan
    Write-Host ""
    Write-Host ("   {0,-3} {1,-28} {2,-7} {3,-9} {4}" -f
                "#", "project", "repos", "ai-ready", "") -ForegroundColor DarkGray
    for ($i = 0; $i -lt $Available.Count; $i++) {
        $p = $Available[$i]
        $repos = if ($null -ne $p.repos) { $p.repos } else { "?" }
        $queue = if ($null -ne $p.ai_ready) { $p.ai_ready } else { "?" }
        # A project that is configured but no longer exists in the organization (renamed,
        # deleted, or a PAT that lost access to it) still gets a row: silently dropping it
        # would read as "you never configured it".
        $note = @()
        if ($p.primary) { $note += "primary" }
        if (-not $p.exists) { $note += "NOT FOUND" }
        $color = if (-not $p.exists) { "DarkYellow" }
                 elseif ($queue -is [int] -and $queue -gt 0) { "White" }
                 else { "DarkGray" }
        Write-Host ("   {0,-3} {1,-28} {2,-7} {3,-9} {4}" -f
                    ($i + 1), $p.name, $repos, $queue, ($note -join ', ')) -ForegroundColor $color
    }
    Write-Host ("   {0,-3} {1}" -f "a", ("all projects (the {0} above)" -f $Available.Count)) -ForegroundColor DarkGray
    Write-Host ""
    Write-Host "   The session's repo and issue menus only show what these projects hold." -ForegroundColor DarkGray
    Write-Host "   Type your choice, then press Enter to confirm." -ForegroundColor DarkGray
    Write-Host "   Examples: 2   |   1,3   |   1-3   |   a" -ForegroundColor DarkGray
}

function Select-AdoProjects {
    param(
        [array]$Available,
        [string[]]$Requested = @(),   # -Project: skips the menu
        [switch]$All,                 # -AllProjects: takes everything, skips the menu
        [switch]$NonInteractive       # scheduled runs: every configured project
    )
    if (-not $Available -or $Available.Count -eq 0) { return @() }
    if ($Requested -and $Requested.Count -gt 0) {
        return Resolve-ProjectRequest -Available $Available -Requested $Requested
    }
    if ($All -or $NonInteractive) { return $Available }
    # One project configured is the single-project setup this loop started as: there is
    # nothing to choose, and asking would be a menu with one row.
    if ($Available.Count -eq 1) { return $Available }

    Show-AdoProjects -Available $Available

    for ($try = 1; $try -le 5; $try++) {
        # With stdin redirected (no terminal) Read-Host returns nothing at EOF, and
        # (Read-Host ...).Trim() would throw a null-method error before the attempt
        # counter can report anything useful. Via a variable, [string]$null is "".
        $raw = Read-Host "   Selection"
        $answer = ([string]$raw).Trim()
        if (-not $answer) {
            Write-Host "   Type a number, a range, or 'a' for all projects - then press Enter." -ForegroundColor Yellow
            continue
        }
        if ($answer -ieq 'a' -or $answer -ieq 'all') { return $Available }

        $idx = New-Object System.Collections.Generic.List[int]
        $bad = $null
        foreach ($part in ($answer -split '[,;\s]+' | Where-Object { $_ })) {
            if ($part -match '^(\d+)\s*-\s*(\d+)$') {
                $from = [int]$matches[1]; $to = [int]$matches[2]
                if ($from -gt $to) { $t = $from; $from = $to; $to = $t }
                foreach ($n in $from..$to) { $idx.Add($n) }
            } elseif ($part -match '^\d+$') {
                $idx.Add([int]$part)
            } else {
                $bad = $part; break
            }
        }
        if ($bad) {
            # A name is a perfectly reasonable thing to type in a menu of names.
            $byName = $Available | Where-Object { $_.name -ieq $answer }
            if ($byName) { return @(@($byName)[0]) }
            Write-Host "   '$bad' is not a number, a range or a project name." -ForegroundColor Yellow
            continue
        }

        $outside = @($idx | Where-Object { $_ -lt 1 -or $_ -gt $Available.Count })
        if ($outside.Count -gt 0) {
            Write-Host ("   Out of range: {0} (there are {1} projects)." -f ($outside -join ', '), $Available.Count) -ForegroundColor Yellow
            continue
        }
        $picked = @($idx | Sort-Object -Unique | ForEach-Object { $Available[$_ - 1] })
        $gone = @($picked | Where-Object { -not $_.exists })
        if ($gone.Count -gt 0) {
            # Picking one would send every query in the session to a project that answers
            # 404, which reads as an empty board rather than as a broken selection.
            Write-Host ("   {0} is configured but not found in the organization; pick another." -f
                        (($gone | ForEach-Object { $_.name }) -join ', ')) -ForegroundColor Yellow
            continue
        }
        if ($picked.Count -gt 0) { return $picked }
        Write-Host "   Nothing selected." -ForegroundColor Yellow
    }
    throw "No valid project selection after 5 attempts."
}

function Set-LoopProjectScope {
    # ado.py reads LOOP_PROJECTS on every command, including the ones the subagents run.
    # ADO_PROJECT follows the first pick: the paths that still need one project (the
    # pipeline trigger, a bare repo name with no --project) must land inside the selection
    # rather than on whatever .env happened to list first.
    param([array]$Projects)
    if (-not $Projects -or $Projects.Count -eq 0) {
        Remove-Item env:LOOP_PROJECTS -ErrorAction SilentlyContinue
        return
    }
    $names = @($Projects | ForEach-Object { $_.name })
    $env:LOOP_PROJECTS = $names -join ';'
    $env:ADO_PROJECT = $names[0]
}
