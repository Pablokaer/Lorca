# mode-select.ps1
# Shared helper: picks WHAT a session runs - the full cycle, only the queue, or only the hunt.
#
# A pass of cycle.ps1 is four steps (approval gate, PR triage, /next-issue, /hunt-bugs) and
# a run mode is nothing more than which of them are switched on:
#
#   full    all four. The hunt feeds the queue, so the cycle restarts on its own.
#   issues  gate + triage + /next-issue. Drains the queue of the selected repos and files
#           nothing new; it stops on its own when no ai-ready item is left (DrainQueue).
#   hunt    /hunt-bugs only. The gate and the triage are off on purpose: a hunt opens no
#           PR, so there is no vote to act on and no policy to guarantee.
#
# The queue-drain stop is what makes `issues` mean "resolve everything that is ready":
# /next-issue takes ONE item per pass, so without it you would have to guess a pass count.
#
# Dot-source it from a script in this folder:
#     . (Join-Path $PSScriptRoot 'mode-select.ps1')
# then:
#     $mode = Select-RunMode -Requested $Mode -NonInteractive:$Unattended

if (-not (Get-Command New-MenuBack -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot 'menu-common.ps1')
}

function Get-RunModes {
    # Policy/Triage/Issues/Hunt are the four steps of a pass; DrainQueue asks the queue
    # before each /next-issue and ends the session when it comes back empty.
    @(
        [pscustomobject]@{
            Key   = 'full'
            Name  = 'Full cycle'
            Steps = 'gate + triage + /next-issue + /hunt-bugs'
            Policy = $true; Triage = $true; Issues = $true; Hunt = $true
            DrainQueue = $false
            Blurb = 'what the loop ships today: the hunt refills the queue it just drained'
        }
        [pscustomobject]@{
            Key   = 'issues'
            Name  = 'Issues only'
            Steps = 'gate + triage + /next-issue'
            Policy = $true; Triage = $true; Issues = $true; Hunt = $false
            DrainQueue = $true
            Blurb = 'drains the ai-ready queue, files no new work, stops when it is empty'
        }
        [pscustomobject]@{
            Key   = 'hunt'
            Name  = 'Hunt only'
            Steps = '/hunt-bugs'
            Policy = $false; Triage = $false; Issues = $false; Hunt = $true
            DrainQueue = $false
            Blurb = 'only looks for work; nobody implements it in this session'
        }
    )
}

function Get-SingleIssueRunMode {
    # The mode the "pick issue(s)" session runs, and the reason it is NOT in the menu above:
    # you never choose it, choosing the items does. Same shape as the others so the loop body
    # in cycle.ps1 needs no special case - it just runs one pass per selected item.
    #
    # Two steps only, and each omission is deliberate:
    #   gate   stays ON. The PRs this session opens need a min-approvers policy to exist
    #          before they are created, or `ado.py pr` refuses to arm auto-complete and your
    #          Approve merges nothing.
    #   triage is OFF. It acts on the votes of OTHER PRs in the same repo; merging and
    #          abandoning work you did not ask about is not what "work these items" means.
    #   hunt   is OFF. It only ever files new items, and this session is about items that
    #          already exist.
    param([string[]]$Identifiers = @())
    $ids = @($Identifiers | Where-Object { $_ })
    $label = if ($ids.Count -eq 0) { "the chosen item" }
             elseif ($ids.Count -eq 1) { $ids[0] }
             else { "x{0} ({1})" -f $ids.Count, ($ids -join ', ') }
    [pscustomobject]@{
        Key   = 'issue'
        Name  = $(if ($ids.Count -gt 1) { "Selected issues" } else { "Single issue" })
        Steps = ("gate + /next-issue {0}" -f $label)
        Policy = $true; Triage = $false; Issues = $true; Hunt = $false
        DrainQueue = $false
        Blurb = 'works exactly the item(s) you picked, one pass each, then ends'
    }
}

function Resolve-RunModeRequest {
    # Matches -Mode against the keys/names, case-insensitively. An unmatched value is an
    # error, not a silent fallback: a scheduled run that quietly hunts instead of draining
    # the queue (or the other way round) is worse than a run that refuses to start.
    param([string]$Requested)
    $all = Get-RunModes
    $hit = $all | Where-Object { $_.Key -ieq $Requested -or $_.Name -ieq $Requested }
    if (-not $hit) {
        $keys = ($all | ForEach-Object { $_.Key }) -join ', '
        throw "-Mode '$Requested' is not a run mode. Available: $keys"
    }
    return @($hit)[0]
}

function Select-RunMode {
    # Menu (or -Mode / -NonInteractive to skip it). Sits between the repo menu and the
    # pass-count menu, because the answer changes what a "pass" even does.
    param(
        [string]$Requested,          # -Mode: skips the menu
        [switch]$NonInteractive,     # scheduled runs: take the default (full cycle)
        [switch]$CanGoBack           # false when every menu before this one was skipped
    )
    $all = Get-RunModes
    if ($Requested) { return Resolve-RunModeRequest -Requested $Requested }
    if ($NonInteractive) { return $all[0] }

    Write-Host ""
    Write-Host "  What should this session run?" -ForegroundColor Cyan
    Write-Host ""
    Write-Host ("   {0,-3} {1,-13} {2,-38} {3}" -f "#", "mode", "steps per pass", "what it means") -ForegroundColor DarkGray
    for ($i = 0; $i -lt $all.Count; $i++) {
        $m = $all[$i]
        Write-Host ("   {0,-3} {1,-13} {2,-38} {3}" -f ($i + 1), $m.Name, $m.Steps, $m.Blurb)
    }
    if ($CanGoBack) { Write-MenuBackHint "back to the repo menu" }
    Write-Host ""
    # Enter confirms what you typed; it is not a shortcut for mode 1. An empty line asks
    # again - a session that silently runs the full cycle when you meant 'hunt' opens PRs
    # you never asked for.
    Write-Host ("   Type a number (1-{0}) or a mode name, then press Enter to confirm." -f $all.Count) -ForegroundColor DarkGray

    for ($try = 1; $try -le 5; $try++) {
        # With stdin redirected (no terminal) Read-Host returns nothing at EOF, and
        # (Read-Host ...).Trim() would throw a null-method error before the attempt
        # counter can report anything useful. Via a variable, [string]$null is "".
        $raw = Read-Host "   Mode"
        $answer = ([string]$raw).Trim()
        if (-not $answer) {
            Write-Host ("   Type a number (1-{0}) or a mode name - then press Enter." -f $all.Count) -ForegroundColor Yellow
            continue
        }
        if ($CanGoBack -and (Test-MenuBackAnswer $answer)) { return New-MenuBack }
        if ($answer -match '^\d+$') {
            $n = [int]$answer
            if ($n -ge 1 -and $n -le $all.Count) { return $all[$n - 1] }
            Write-Host ("   Out of range (there are {0} modes)." -f $all.Count) -ForegroundColor Yellow
            continue
        }
        $hit = $all | Where-Object { $_.Key -ieq $answer -or $_.Name -ieq $answer }
        if ($hit) { return @($hit)[0] }
        Write-Host "   '$answer' is not a mode number or name." -ForegroundColor Yellow
    }
    throw "No valid run mode after 5 attempts."
}
