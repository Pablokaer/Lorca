# issue-select.ps1
# Shared helper: lists the Azure Boards work items and lets you pick WHICH of them a session
# should work. This is the menu behind the "Pick issue(s)" choice in session-select.ps1.
#
# You may pick ONE or SEVERAL. The order you type is the order they are worked: the session
# runs one pass per selected item, in that order, and ends. That matters when the items depend
# on each other - the provider first, then what builds on it.
#
# 'b' goes BACK to the previous menu (the session-kind one). Nothing has been claimed at this
# point, so a wrong turn at the first menu costs nothing but the keystroke.
#
# It is backed by `ado.py list`, which is read-only: opening this menu claims nothing and
# moves no tag, so browsing the board costs an item nothing even if you pick another one
# (or none at all). The claim happens later, inside /next-issue, on the items you chose, one
# pass at a time.
#
# The list is deliberately WIDER than the loop's own queue. `ado.py next` only ever sees
# items that are ai-ready, unclaimed and resolvable; here you get every OPEN item, with a
# `queue` column saying which of them the loop would have taken on its own. The reason is
# that this menu exists precisely for the items the queue would not pick: a bug nobody
# tagged ai-ready yet is the normal case for "work this one now".
#
# Two kinds of row are still refused, because the loop cannot act on them:
#   - no repo      the item resolves to no Azure Repo (see `blocked`); /work-issue would
#                  stop at step 0 anyway, so the menu says so up front instead. One such row
#                  refuses the WHOLE selection - see Assert-IssuesWorkable.
#   - already held another session is on it (ai-working). That one is a warning, not a
#                  refusal - you may well be restarting a run that died.
#
# Dot-source it from a script in this folder:
#     . (Join-Path $PSScriptRoot 'issue-select.ps1')
# then:
#     $pick = Select-AdoIssues -Available (Get-AdoIssues) -Requested $Issue
#     if ($pick.Back) { ... }          # the user asked for the previous menu
#     $issues = $pick.Issues           # one or more, in the order they should be worked
#     $scope  = Get-IssueRepoScope -Issues $issues

# Get-PythonCmd resolves WHICH interpreter runs ado.py (`python` on Windows, `python3` on
# macOS - see python-resolve.ps1). Guarded, so this helper works whether or not the runner
# that dot-sourced it loaded the resolver first.
if (-not (Get-Command Get-PythonCmd -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot 'python-resolve.ps1')
}

function Get-AdoIssues {
    # Objects from `ado.py list`: .identifier .id .project .title .type .state .tags
    # .area_path .ready .working .in_review .repo_url .repo_name .repo_source .blocked .url
    # An integration item (Target-Repos:) also carries .repo_urls / .repo_names (every repo
    # it targets, in dependency order) and .multi_repo. .repo_url stays the first of them.
    param(
        [switch]$IncludeClosed,       # --all: also items in a closed state
        [int]$Top = 200
    )
    $cmdArgs = @("scripts/ado.py", "list", "--top", $Top)
    if ($IncludeClosed) { $cmdArgs += "--all" }
    $raw = & (Get-PythonCmd) @cmdArgs
    if ($LASTEXITCODE -ne 0) { Write-Warning "ado.py list failed."; return @() }
    try { return @(($raw -join "`n") | ConvertFrom-Json) }
    catch { Write-Warning "ado.py list returned invalid JSON."; return @() }
}

function Get-IssueQueueLabel {
    # The `queue` column: what the loop currently thinks of this item.
    param($Issue)
    if ($Issue.blocked)   { return @("NO REPO",  "Red") }
    if ($Issue.working)   { return @("working",  "Yellow") }
    if ($Issue.in_review) { return @("in review", "DarkGray") }
    if ($Issue.ready)     { return @("ai-ready", "White") }
    return @("-", "Gray")
}

function Format-IssueCell {
    # Fixed-width cell, truncated with a trailing '.' so a long title cannot wrap the row
    # and turn the table into noise.
    param([string]$Text, [int]$Width)
    $t = ([string]$Text).Trim()
    if ($t.Length -gt $Width) { return $t.Substring(0, $Width - 1) + "." }
    return $t.PadRight($Width)
}

function New-IssueSelection {
    # What Select-AdoIssues returns. A bare array could not tell "go back to the previous
    # menu" apart from "nothing selected", and PowerShell unrolls a one-element array into a
    # single object on the way out of a function - so the answer is always this wrapper.
    param([array]$Issues = @(), [switch]$Back)
    [pscustomobject]@{ Back = [bool]$Back; Issues = @($Issues) }
}

function Select-UniqueIssues {
    # Same item typed twice (line 3 and ADO-24, say) is ONE pass, not two. The first mention
    # keeps its place: the order of the selection is the order the items get worked.
    param([array]$Issues)
    $seen = @{}
    $out = @()
    foreach ($it in $Issues) {
        $key = [int]$it.id
        if ($seen.ContainsKey($key)) { continue }
        $seen[$key] = $true
        $out += $it
    }
    return @($out)
}

function Show-AdoIssues {
    param([array]$Available)
    # The project column only earns its space when the board spans more than one: with a
    # single project every row would repeat the same word, and the title loses the space.
    $multi = @($Available | ForEach-Object { $_.project } | Sort-Object -Unique |
               Where-Object { $_ }).Count -gt 1
    Write-Host ""
    Write-Host "  Which issue(s) should this session work on?" -ForegroundColor Cyan
    Write-Host ""
    if ($multi) {
        Write-Host ("   {0,-3} {1,-8} {2,-6} {3,-12} {4,-10} {5,-16} {6,-16} {7}" -f
                    "#", "item", "type", "state", "queue", "project", "repo", "title") -ForegroundColor DarkGray
    } else {
        Write-Host ("   {0,-3} {1,-8} {2,-6} {3,-12} {4,-10} {5,-18} {6}" -f
                    "#", "item", "type", "state", "queue", "repo", "title") -ForegroundColor DarkGray
    }
    for ($i = 0; $i -lt $Available.Count; $i++) {
        $it = $Available[$i]
        $label, $color = Get-IssueQueueLabel $it
        $repo = if ($it.repo_name) { $it.repo_name } else { "-" }
        # An integration item is worked in several repos: say so here, or the row reads as if
        # only the first one were involved.
        if ($it.multi_repo) { $repo = "{0} +{1}" -f $repo, (@($it.repo_urls).Count - 1) }
        if ($multi) {
            Write-Host ("   {0,-3} {1,-8} {2,-6} {3,-12} {4,-10} {5,-16} {6} {7}" -f
                        ($i + 1),
                        $it.identifier,
                        (Format-IssueCell $it.type 6),
                        (Format-IssueCell $it.state 12),
                        $label,
                        (Format-IssueCell $it.project 16),
                        (Format-IssueCell $repo 16),
                        (Format-IssueCell $it.title 42)) -ForegroundColor $color
        } else {
            Write-Host ("   {0,-3} {1,-8} {2,-6} {3,-12} {4,-10} {5} {6}" -f
                        ($i + 1),
                        $it.identifier,
                        (Format-IssueCell $it.type 6),
                        (Format-IssueCell $it.state 12),
                        $label,
                        (Format-IssueCell $repo 18),
                        (Format-IssueCell $it.title 58)) -ForegroundColor $color
        }
    }
    Write-Host ("   {0,-3} {1}" -f "b", "back to the previous menu (nothing is claimed yet)") -ForegroundColor DarkGray
    Write-Host ""
    if (@($Available | Where-Object { $_.blocked }).Count -gt 0) {
        Write-Host "   NO REPO = the item resolves to no Azure Repo; the loop cannot work it." -ForegroundColor DarkGray
    }
    Write-Host "   The list is every OPEN item, not just the ai-ready queue - 'queue' says which is which." -ForegroundColor DarkGray
    if (@($Available | Where-Object { $_.multi_repo }).Count -gt 0) {
        Write-Host "   'repo +1' = integration item (Target-Repos:); the session scope becomes every repo it names." -ForegroundColor DarkGray
    }
}

function Resolve-IssueRequest {
    # Matches ONE -Issue value against the listed items: '7', 'ADO-7' or '#7' all find ADO-7.
    # Falls back to a second query that includes the closed items, so `-Issue 7` on an item
    # somebody already closed fails with "it is closed" instead of "no such item".
    param([array]$Available, [string]$Requested)
    $want = ([string]$Requested).Trim()
    # -match (not -notmatch): only the positive operator is documented to fill $Matches.
    if (-not ($want -match '^(?:ADO-|AB#|#)?(\d+)$')) {
        throw "-Issue '$Requested' is not a work item id (use 42 or ADO-42)."
    }
    $num = [int]$matches[1]
    $hit = @($Available | Where-Object { [int]$_.id -eq $num })
    if ($hit.Count -gt 0) { return $hit[0] }

    # Via a variable, never `Get-AdoIssues | Where-Object`: on PowerShell 5.1 the array
    # ConvertFrom-Json built arrives at the pipeline as ONE object, so the filter would see
    # a single Object[] instead of the items. Assigning first restores normal unrolling.
    $everything = Get-AdoIssues -IncludeClosed
    $closed = @($everything | Where-Object { [int]$_.id -eq $num })
    if ($closed.Count -gt 0) {
        throw ("ADO-{0} is '{1}' - a closed state. Reopen it (or drop -Issue) before working it." -f
               $num, $closed[0].state)
    }
    throw ("ADO-{0} is not in this project's work items (or the repo scope hides it)." -f $num)
}

function Assert-IssuesWorkable {
    # The one hard refusal: an item with no repository. /work-issue stops at its step 0 for
    # exactly this reason, so failing here saves a whole `claude` run - and, more to the
    # point, saves claiming items the loop then cannot deliver.
    #
    # A single bad row refuses the WHOLE selection instead of being dropped from it: quietly
    # working 3 of the 4 items you asked for, and saying so nowhere, is the failure mode this
    # menu exists to prevent.
    param([array]$Issues)
    $blocked = @($Issues | Where-Object { $_.blocked })
    if ($blocked.Count -gt 0) {
        $why = ($blocked | ForEach-Object { "     {0}: {1}" -f $_.identifier, $_.blocked }) -join "`n"
        throw ("{0} has no repository configured, so the loop cannot work it:`n{1}" -f
               (($blocked | ForEach-Object { $_.identifier }) -join ', '), $why)
    }
    foreach ($it in $Issues) {
        if ($it.working) {
            Write-Host ("   Note: {0} is tagged ai-working - another session may be on it right now." -f
                        $it.identifier) -ForegroundColor Yellow
        }
        if ($it.in_review) {
            Write-Host ("   Note: {0} already has a PR waiting for a vote (ai-in-review); this opens a second one." -f
                        $it.identifier) -ForegroundColor Yellow
        }
    }
    # Several items in the SAME repo is allowed and often what you want - but each pass clones
    # the repo again from its default branch, so item 2 does not see item 1's change until you
    # have voted its PR through. Worth knowing before the passes run, not after the conflict.
    $together = @($Issues | Group-Object -Property { ([string]$_.repo_url).ToLowerInvariant() } |
                  Where-Object { $_.Count -gt 1 })
    foreach ($g in $together) {
        Write-Host ("   Note: {0} target the same repo; each pass branches from its default branch, so a later one won't see the earlier PR until you merge it." -f
                    (($g.Group | ForEach-Object { $_.identifier }) -join ', ')) -ForegroundColor Yellow
    }
    return @($Issues)
}

function Get-IssueRepoScope {
    # The repos a set of picked items resolves to, shaped like Get-AdoRepos' rows so
    # Set-LoopRepoScope and the session logs need no special case.
    #
    # Deduped by URL (two items in the same repo are one entry in LOOP_REPOS), and an
    # integration item contributes EVERY repo it names: `ado.py next` refuses an item whose
    # repos are not all in scope, so anything less would make the loop skip its own pick.
    param([array]$Issues)
    $seen = @{}
    $out = @()
    foreach ($it in $Issues) {
        $urls = @($it.repo_urls | Where-Object { $_ })
        if ($urls.Count -eq 0) { $urls = @($it.repo_url) }
        $names = @($it.repo_names | Where-Object { $_ })
        for ($i = 0; $i -lt $urls.Count; $i++) {
            $url = $urls[$i]
            if (-not $url) { continue }
            $key = ([string]$url).ToLowerInvariant().TrimEnd('/')
            if ($seen.ContainsKey($key)) { continue }
            $seen[$key] = $true
            $nm = if ($names.Count -gt $i) { $names[$i] } else { $null }
            if (-not $nm) { $nm = ($url -split '/_git/')[-1] }
            $out += [pscustomobject]@{
                name      = $nm
                repo_url  = $url
                # Read from the URL, not from the item: an item in one project can name a
                # repo in another (a Target-Repo line crossing over), and the session log
                # has to say where the change actually lands.
                project   = ($url -split '/_git/')[0].Split('/')[-1]
                area_path = $it.area_path
                ai_ready  = $null
            }
        }
    }
    return @($out)
}

function Select-AdoIssues {
    param(
        [array]$Available,
        [string[]]$Requested = @()   # -Issue (one or more ids): skips the menu
    )
    $want = @($Requested | Where-Object { ([string]$_).Trim() })
    if ($want.Count -gt 0) {
        $picked = @()
        foreach ($one in $want) { $picked += (Resolve-IssueRequest -Available $Available -Requested $one) }
        return (New-IssueSelection -Issues (Assert-IssuesWorkable (Select-UniqueIssues $picked)))
    }
    if (-not $Available -or $Available.Count -eq 0) {
        throw "No open work item in the selected project(s) - nothing to pick."
    }

    Show-AdoIssues -Available $Available
    # Enter only confirms what you typed. There is no default: picking the wrong item spends
    # a whole loop on the wrong change.
    Write-Host ("   Type your choice, then press Enter to confirm. There are {0} items." -f
                $Available.Count) -ForegroundColor DarkGray
    Write-Host "   Examples: 2   |   1,3,4   |   2-5   |   ADO-42   |   1,ADO-42   |   b" -ForegroundColor DarkGray
    Write-Host "   Several items = one pass each, worked in the order you type them." -ForegroundColor DarkGray

    for ($try = 1; $try -le 5; $try++) {
        # With stdin redirected (no terminal) Read-Host returns nothing at EOF, and
        # (Read-Host ...).Trim() would throw a null-method error before the attempt
        # counter can report anything useful. Via a variable, [string]$null is "".
        $raw = Read-Host "   Issues"
        $answer = ([string]$raw).Trim()
        if (-not $answer) {
            Write-Host "   Type line numbers, work item ids, or 'b' to go back - then press Enter." -ForegroundColor Yellow
            continue
        }
        # Only on its own: 'b' means "I picked the wrong path at the first menu", so mixing it
        # with a selection has no meaning worth guessing at.
        if ($answer -ieq 'b' -or $answer -ieq 'back') { return (New-IssueSelection -Back) }

        $picked = @()
        $bad = $null
        # A bare number is the LINE number (what the table shows), not the work item id -
        # 'ADO-7' or '#7' is how you ask for an id. Anything else would make the two
        # meanings collide on small boards, where line 7 and ADO-7 can both exist.
        foreach ($part in ($answer -split '[,;\s]+' | Where-Object { $_ })) {
            if ($part -match '^(\d+)\s*-\s*(\d+)$') {
                $from = [int]$matches[1]; $to = [int]$matches[2]
                if ($from -gt $to) { $t = $from; $from = $to; $to = $t }
                $out = @(@($from, $to) | Where-Object { $_ -lt 1 -or $_ -gt $Available.Count })
                if ($out.Count -gt 0) {
                    $bad = "Out of range: {0} (there are {1} items)." -f ($out -join ', '), $Available.Count
                    break
                }
                foreach ($n in $from..$to) { $picked += $Available[$n - 1] }
            } elseif ($part -match '^\d+$') {
                $n = [int]$part
                if ($n -lt 1 -or $n -gt $Available.Count) {
                    $bad = "Out of range: {0} (there are {1} items; use ADO-{0} for the work item id)." -f
                           $n, $Available.Count
                    break
                }
                $picked += $Available[$n - 1]
            } elseif ($part -match '^(?:ADO-|AB#|#)(\d+)$') {
                $num = [int]$matches[1]
                $hit = @($Available | Where-Object { [int]$_.id -eq $num })
                if ($hit.Count -eq 0) { $bad = "ADO-$num is not in the list above."; break }
                $picked += $hit[0]
            } else {
                $bad = "'$part' is not a line number, a range or a work item id."
                break
            }
        }
        if ($bad) { Write-Host "   $bad" -ForegroundColor Yellow; continue }
        if ($picked.Count -eq 0) { Write-Host "   Nothing selected." -ForegroundColor Yellow; continue }

        try { return (New-IssueSelection -Issues (Assert-IssuesWorkable (Select-UniqueIssues $picked))) }
        catch {
            # A refused row (no repo) is a bad pick, not a dead session: say why and let
            # the next attempt choose another line.
            Write-Host ("   " + $_.Exception.Message) -ForegroundColor Yellow
            continue
        }
    }
    throw "No valid issue selection after 5 attempts."
}
