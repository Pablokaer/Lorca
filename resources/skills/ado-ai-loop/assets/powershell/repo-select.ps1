# repo-select.ps1
# Shared helper: lists the project's Azure Repos and lets you pick which ones a session
# should act on. The selection is exported as LOOP_REPOS, which scripts/ado.py reads for
# every command - so the queue (next/poll), the PR triage and the hunter's filings are all
# limited to the repos you picked, even the ado.py calls the subagents make on their own.
#
# Dot-source it from a script in this folder:
#     . (Join-Path $PSScriptRoot 'repo-select.ps1')
# then:
#     $repos = Get-AdoRepos -AllRepos:(-not $WatchedOnly)
#     $repos = Select-AdoRepos -Available $repos -Requested $Repo -All:$AllRepos
#     Set-LoopRepoScope $repos

# Get-PythonCmd resolves WHICH interpreter runs ado.py (`python` on Windows, `python3` on
# macOS - see python-resolve.ps1). Guarded, so this helper works whether or not the runner
# that dot-sourced it loaded the resolver first.
if (-not (Get-Command Get-PythonCmd -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot 'python-resolve.ps1')
}
if (-not (Get-Command New-MenuBack -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot 'menu-common.ps1')
}

function Get-AdoRepos {
    # Objects with .name / .repo_url / .area_path / .ai_ready (ai-ready items resolving there).
    param([switch]$AllRepos = $true)
    $cmdArgs = @("scripts/ado.py", "repos", "--with-queue")
    if ($AllRepos) { $cmdArgs += "--all" }
    $raw = & (Get-PythonCmd) @cmdArgs
    if ($LASTEXITCODE -ne 0) { Write-Warning "ado.py repos failed."; return @() }
    try { return @(($raw -join "`n") | ConvertFrom-Json) }
    catch { Write-Warning "ado.py repos returned invalid JSON."; return @() }
}

function Resolve-RepoRequest {
    # Matches what the user typed (-Repo) against the available repos: full URL or name,
    # case-insensitive. An unmatched value is an error, not a silent drop - running the loop
    # on the wrong set of repos is worse than not running it.
    param([array]$Available, [string[]]$Requested)
    $picked = @()
    foreach ($want in $Requested) {
        $w = $want.Trim().TrimEnd('/')
        if (-not $w) { continue }
        $hit = $Available | Where-Object {
            $_.repo_url -ieq $w -or $_.name -ieq $w -or ($_.repo_url -replace '\.git$','') -ieq ($w -replace '\.git$','')
        }
        if (-not $hit) {
            $names = ($Available | ForEach-Object { $_.name }) -join ', '
            throw "-Repo '$want' matches no repo in this project. Available: $names"
        }
        $picked += $hit
    }
    return @($picked | Sort-Object repo_url -Unique)
}

function Select-AdoRepos {
    param(
        [array]$Available,
        [string[]]$Requested = @(),   # -Repo: skips the menu
        [switch]$All,                 # -AllRepos: takes everything, skips the menu
        [switch]$CanGoBack            # false when every menu before this one was skipped
    )
    if (-not $Available -or $Available.Count -eq 0) { return @() }
    if ($Requested -and $Requested.Count -gt 0) {
        return Resolve-RepoRequest -Available $Available -Requested $Requested
    }
    if ($All) { return $Available }
    # One repo in scope is not a choice - except when there is a menu behind this one to go
    # back to, in which case skipping it would trap you in a session you cannot correct.
    if ($Available.Count -eq 1 -and -not $CanGoBack) { return $Available }

    Write-Host ""
    Write-Host "  Which repos should this session work on?" -ForegroundColor Cyan
    Write-Host ""
    # The project column only earns its space when the session spans more than one: with a
    # single project every row would repeat the same word.
    $multi = @($Available | ForEach-Object { $_.project } | Sort-Object -Unique |
               Where-Object { $_ }).Count -gt 1
    if ($multi) {
        Write-Host ("   {0,-3} {1,-24} {2,-18} {3,-9} {4}" -f
                    "#", "repo", "project", "ai-ready", "area path") -ForegroundColor DarkGray
    } else {
        Write-Host ("   {0,-3} {1,-34} {2,-9} {3}" -f "#", "repo", "ai-ready", "area path") -ForegroundColor DarkGray
    }
    for ($i = 0; $i -lt $Available.Count; $i++) {
        $r = $Available[$i]
        $queue = if ($null -ne $r.ai_ready) { $r.ai_ready } else { "?" }
        $color = if ($queue -is [int] -and $queue -gt 0) { "White" } else { "DarkGray" }
        $area = if ($r.area_path) { $r.area_path } else { "-" }
        if ($multi) {
            Write-Host ("   {0,-3} {1,-24} {2,-18} {3,-9} {4}" -f
                        ($i + 1), $r.name, $r.project, $queue, $area) -ForegroundColor $color
        } else {
            Write-Host ("   {0,-3} {1,-34} {2,-9} {3}" -f ($i + 1), $r.name, $queue, $area) -ForegroundColor $color
        }
    }
    # 'all' is a typed choice like any other, NOT what Enter means on its own: Enter only
    # confirms what you typed. An empty line asks again instead of silently widening the
    # session's scope to every repo in the project.
    Write-Host ("   {0,-3} {1}" -f "a", ("all repos (the {0} above)" -f $Available.Count)) -ForegroundColor DarkGray
    if ($CanGoBack) { Write-MenuBackHint "back to the previous menu" }
    Write-Host ""
    Write-Host "   Type your choice, then press Enter to confirm." -ForegroundColor DarkGray
    Write-Host "   Examples: 2   |   1,3,4   |   2-5   |   a" -ForegroundColor DarkGray

    for ($try = 1; $try -le 5; $try++) {
        # With stdin redirected (no terminal) Read-Host returns nothing at EOF, and
        # (Read-Host ...).Trim() would throw a null-method error before the attempt
        # counter can report anything useful. Via a variable, [string]$null is "".
        $raw = Read-Host "   Selection"
        $answer = ([string]$raw).Trim()
        if (-not $answer) {
            Write-Host "   Type a number, a range, or 'a' for all repos - then press Enter." -ForegroundColor Yellow
            continue
        }
        if ($CanGoBack -and (Test-MenuBackAnswer $answer)) { return New-MenuBack }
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
        if ($bad) { Write-Host "   '$bad' is not a number or a range." -ForegroundColor Yellow; continue }

        $outside = @($idx | Where-Object { $_ -lt 1 -or $_ -gt $Available.Count })
        if ($outside.Count -gt 0) {
            Write-Host ("   Out of range: {0} (there are {1} repos)." -f ($outside -join ', '), $Available.Count) -ForegroundColor Yellow
            continue
        }
        $picked = @($idx | Sort-Object -Unique | ForEach-Object { $Available[$_ - 1] })
        if ($picked.Count -gt 0) { return $picked }
        Write-Host "   Nothing selected." -ForegroundColor Yellow
    }
    throw "No valid repo selection after 5 attempts."
}

function Set-LoopRepoScope {
    # ado.py reads LOOP_REPOS on every command, including the ones the subagents run.
    param([array]$Repos)
    if (-not $Repos -or $Repos.Count -eq 0) {
        Remove-Item env:LOOP_REPOS -ErrorAction SilentlyContinue
        return
    }
    $env:LOOP_REPOS = ($Repos | ForEach-Object { $_.repo_url }) -join ';'
}
