# session-select.ps1
# Shared helper: the FIRST menu of a session - what this run is about at all.
#
# Everything else in cycle.ps1 used to assume the same answer: "a repo session". You pick
# repos, a run mode and a pass count, and the loop then decides for itself WHICH work item
# to take (the top of the ai-ready queue). That is the right shape when you want the loop
# to keep itself busy, and the wrong one when you already know the single item you want
# done - there was no way to say "that one" without editing the queue by hand.
#
# So a session now starts by choosing between the two:
#
#   issue   Pick one or more work items from a list of the board and run the loop on exactly
#           those. The repos come from the items themselves, so the repo/mode/pass-count menus
#           have nothing left to ask: it is one pass per selected item, in the order you
#           picked them, and then the session ends. That menu can also send you back here.
#   repo    The session this script has always run: pick repos, then a run mode, then how
#           many passes, and let the queue decide the items.
#
# Both paths meet again at the model menu - the tier question is the same either way.
#
# Dot-source it from a script in this folder:
#     . (Join-Path $PSScriptRoot 'session-select.ps1')
# then:
#     $kind = Select-SessionKind -Requested $Kind -NonInteractive:$Unattended

if (-not (Get-Command New-MenuBack -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot 'menu-common.ps1')
}

function Get-SessionKinds {
    # Key is what -Issue / -Repo resolve to; the menu shows Name/Steps/Blurb.
    @(
        [pscustomobject]@{
            Key   = 'issue'
            Name  = 'Pick issue(s)'
            Steps = 'each item -> one pass'
            Blurb = 'you already know what you want done; pick one or several, skips the repo/mode/loop menus'
        }
        [pscustomobject]@{
            Key   = 'repo'
            Name  = 'Pick a repo'
            Steps = 'repos -> mode -> loops'
            Blurb = 'the usual session: the queue picks the items, you set the length'
        }
    )
}

function Resolve-SessionKindRequest {
    # Matches a -Kind/implied value against the keys/names, case-insensitively. An
    # unmatched value is an error rather than a fallback: silently running the whole repo
    # session when you asked for one item is exactly the surprise this menu exists to stop.
    param([string]$Requested)
    $all = Get-SessionKinds
    $hit = $all | Where-Object { $_.Key -ieq $Requested -or $_.Name -ieq $Requested }
    if (-not $hit) {
        $keys = ($all | ForEach-Object { $_.Key }) -join ', '
        throw "'$Requested' is not a session kind. Available: $keys"
    }
    return @($hit)[0]
}

function Select-SessionKind {
    param(
        [string]$Requested,          # already implied by -Issue / -Repo / -AllRepos / -Mode
        [switch]$NonInteractive,     # scheduled runs: the repo session, as before
        [switch]$CanGoBack           # false when the project menu was skipped: no step behind
    )
    $all = Get-SessionKinds
    if ($Requested) { return Resolve-SessionKindRequest -Requested $Requested }
    # A run with no terminal keeps doing what it did before this menu existed. The issue
    # path is interactive by definition - there is nobody to pick the item.
    if ($NonInteractive) { return (Resolve-SessionKindRequest -Requested 'repo') }

    Write-Host ""
    Write-Host "  What do you want to work on?" -ForegroundColor Cyan
    Write-Host ""
    Write-Host ("   {0,-3} {1,-15} {2,-24} {3}" -f "#", "choice", "what happens next", "when to use it") -ForegroundColor DarkGray
    for ($i = 0; $i -lt $all.Count; $i++) {
        $k = $all[$i]
        Write-Host ("   {0,-3} {1,-15} {2,-24} {3}" -f ($i + 1), $k.Name, $k.Steps, $k.Blurb)
    }
    if ($CanGoBack) { Write-MenuBackHint "back to the project menu" }
    Write-Host ""
    # Enter confirms what you typed; it is not a shortcut for choice 1. An empty line asks
    # again, because the two answers lead to completely different sessions.
    Write-Host ("   Type a number (1-{0}), then press Enter to confirm." -f $all.Count) -ForegroundColor DarkGray

    for ($try = 1; $try -le 5; $try++) {
        # With stdin redirected (no terminal) Read-Host returns nothing at EOF, and
        # (Read-Host ...).Trim() would throw a null-method error before the attempt
        # counter can report anything useful. Via a variable, [string]$null is "".
        $raw = Read-Host "   Choice"
        $answer = ([string]$raw).Trim()
        if (-not $answer) {
            Write-Host ("   Type a number (1-{0}) - then press Enter." -f $all.Count) -ForegroundColor Yellow
            continue
        }
        if (Test-MenuBackAnswer $answer) {
            if ($CanGoBack) { return New-MenuBack }
            Write-Host "   This is the first menu - there is nothing behind it." -ForegroundColor Yellow
            continue
        }
        if ($answer -match '^\d+$') {
            $n = [int]$answer
            if ($n -ge 1 -and $n -le $all.Count) { return $all[$n - 1] }
            Write-Host ("   Out of range (there are {0} choices)." -f $all.Count) -ForegroundColor Yellow
            continue
        }
        $hit = $all | Where-Object { $_.Key -ieq $answer -or $_.Name -ieq $answer }
        if ($hit) { return @($hit)[0] }
        Write-Host "   '$answer' is not one of the choices." -ForegroundColor Yellow
    }
    throw "No valid session kind after 5 attempts."
}
