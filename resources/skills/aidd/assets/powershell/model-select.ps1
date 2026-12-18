# model-select.ps1
# Shared helper: picks the MODEL PROFILE a session runs at, and applies it.
#
# A profile has two halves, because the loop spends its tokens in two different places:
#
#   Session -> the model for the `claude -p` run itself (the turn that reads /next-issue
#              and /hunt-bugs and drives the subagents). Applied as a --model flag.
#   Agents  -> the tier each subagent runs at. This is NOT a flag: Claude Code reads a
#              subagent's model from the `model:` line in .claude/agents/<name>.md, and
#              that frontmatter OVERRIDES whatever --model the session was started with.
#              So applying a profile means rewriting that one line per agent file.
#
# Because most of a pass' tokens are burned inside coder / code-reviewer / bug-scout, a
# menu that only passed --model would barely move cost or quality. Hence the rewrite.
#
# Safety: the original `model:` values are snapshotted to .claude/.model-profile.bak.json
# BEFORE the first edit (the file is gitignored). Restore-ModelProfile puts them back at
# the end of the session. If a run is killed (Ctrl+C, crash, closed terminal) the snapshot
# survives on disk, and the next Select-ModelProfile restores it before applying anything
# new - so the agent files never drift away from what is committed.
#
# Dot-source it from a script in this folder:
#     . (Join-Path $PSScriptRoot 'model-select.ps1')
# then:
#     $plan = Select-ModelProfile -Requested $ModelProfile
#     Set-ModelProfile $plan
#     $ClaudeFlags += (Get-ModelFlags $plan)
#     ...   # run the loop
#     Restore-ModelProfile        # in a finally block

# This file lives in .claude/commands/; the agents and the snapshot live one level up.
$script:ModelClaudeDir   = Split-Path $PSScriptRoot -Parent
$script:ModelAgentsDir   = Join-Path $script:ModelClaudeDir 'agents'
$script:ModelBackupFile  = Join-Path $script:ModelClaudeDir '.model-profile.bak.json'

# The six subagents the loop drives. A profile assigns a tier to each one.
$script:ModelAgentNames = @(
    'coder', 'test-runner', 'bug-scout', 'repro-runner', 'code-reviewer', 'triage-reviewer'
)

function Get-ModelProfiles {
    # Session/agent tiers per profile. The tier strings are what `claude --model` and the
    # agent frontmatter both accept: opus | sonnet | haiku.
    #
    # List prices per million tokens (input/output), for the cost column:
    #   opus (Opus 5) $5/$25   sonnet (Sonnet 5) $3/$15   haiku (Haiku 4.5) $1/$5
    @(
        [pscustomobject]@{
            Key     = 'balanced'
            Name    = 'Balanced'
            Session = 'opus'
            Agents  = @{
                'coder' = 'sonnet'; 'test-runner' = 'sonnet'; 'bug-scout' = 'sonnet'
                'repro-runner' = 'sonnet'; 'code-reviewer' = 'opus'; 'triage-reviewer' = 'opus'
            }
            Blurb   = 'what the repo ships today: Sonnet does the work, Opus judges it'
        }
        [pscustomobject]@{
            Key     = 'economy'
            Name    = 'Economy'
            Session = 'sonnet'
            Agents  = @{
                'coder' = 'sonnet'; 'test-runner' = 'haiku'; 'bug-scout' = 'sonnet'
                'repro-runner' = 'sonnet'; 'code-reviewer' = 'sonnet'; 'triage-reviewer' = 'sonnet'
            }
            Blurb   = 'no Opus anywhere; the review gates drop to Sonnet. Cheapest pass'
        }
        [pscustomobject]@{
            Key     = 'max'
            Name    = 'Max'
            Session = 'opus'
            Agents  = @{
                'coder' = 'opus'; 'test-runner' = 'sonnet'; 'bug-scout' = 'opus'
                'repro-runner' = 'opus'; 'code-reviewer' = 'opus'; 'triage-reviewer' = 'opus'
            }
            Blurb   = 'Opus everywhere except the test runner. Most expensive, best diffs'
        }
        [pscustomobject]@{
            Key     = 'cli-default'
            Name    = 'CLI default'
            Session = $null
            Agents  = $null
            Blurb   = 'passes no --model and touches no agent file (pre-menu behaviour)'
        }
    )
}

function Get-ModelFlags {
    # The --model flag pair for the `claude -p` run, or nothing for the CLI default.
    param($Plan)
    if (-not $Plan -or -not $Plan.Session) { return @() }
    return @('--model', $Plan.Session)
}

function Get-AgentModelPath {
    param([string]$Name)
    Join-Path $script:ModelAgentsDir "$Name.md"
}

function Get-AgentFrontMatter {
    # The leading `--- ... ---` block of a file, or $null. Everything the profile touches
    # lives in here; the body is never read or rewritten.
    param([string]$Path)
    if (-not (Test-Path $Path)) { return $null }
    $text = [System.IO.File]::ReadAllText($Path)
    $m = [regex]::Match($text, '(?s)^(---\r?\n.*?\r?\n---)')
    if (-not $m.Success) { return $null }
    return $m.Groups[1].Value
}

function Read-AgentModel {
    # Current `model:` value in an agent's frontmatter, or $null if the file has none.
    param([string]$Path)
    $front = Get-AgentFrontMatter $Path
    if (-not $front) { return $null }
    $m = [regex]::Match($front, '(?m)^model:[ \t]*(\S+)[ \t]*\r?$')
    if (-not $m.Success) { return $null }
    return $m.Groups[1].Value
}

function Write-AgentModel {
    # Rewrites ONLY the `model:` line inside the leading frontmatter block. Reads and
    # writes raw text so the file's existing line endings and UTF-8 bytes survive
    # untouched (these .md files are committed; a CRLF flip would be pure diff noise).
    param([string]$Path, [string]$Tier)
    $front = Get-AgentFrontMatter $Path
    if (-not $front) {
        Write-Warning "No frontmatter in $Path - left as is."
        return $false
    }
    $text = [System.IO.File]::ReadAllText($Path)
    if ($front -notmatch '(?m)^model:[ \t]*\S+[ \t]*\r?$') {
        Write-Warning "No 'model:' line in $Path - left as is."
        return $false
    }
    # ($1) keeps the line's own CR when the file is CRLF, so the rewrite never leaves a
    # single LF line in an otherwise CRLF file (mixed endings would show up as diff noise).
    $newFront = [regex]::Replace($front, '(?m)^model:[ \t]*\S+[ \t]*(\r?)$', ("model: $Tier" + '$1'))
    $newText  = $newFront + $text.Substring($front.Length)
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $newText, $utf8NoBom)
    return $true
}

function Restore-ModelProfile {
    # Puts every agent file back to the tier recorded in the snapshot, then deletes it.
    # Safe to call when no snapshot exists (no-op) and safe to call twice.
    param([switch]$Quiet)
    if (-not (Test-Path $script:ModelBackupFile)) { return $false }
    try {
        $saved = (Get-Content $script:ModelBackupFile -Raw) | ConvertFrom-Json
    } catch {
        Write-Warning "Unreadable model snapshot at $script:ModelBackupFile - delete it and check .claude/agents/*.md by hand."
        return $false
    }
    foreach ($entry in @($saved)) {
        $path = Get-AgentModelPath $entry.agent
        if (-not (Test-Path $path)) { continue }
        if ((Read-AgentModel $path) -eq $entry.model) { continue }
        [void](Write-AgentModel -Path $path -Tier $entry.model)
    }
    Remove-Item $script:ModelBackupFile -ErrorAction SilentlyContinue
    if (-not $Quiet) {
        Write-Host "   Agent models restored to the committed tiers." -ForegroundColor DarkGray
    }
    return $true
}

function Set-ModelProfile {
    # Snapshots the current tiers, then writes the profile's tiers into the agent files.
    # A profile with no Agents map (CLI default) changes nothing.
    param($Plan)
    if (-not $Plan -or -not $Plan.Agents) { return }

    $snapshot = @()
    foreach ($name in $script:ModelAgentNames) {
        $path = Get-AgentModelPath $name
        $current = Read-AgentModel $path
        if (-not $current) {
            Write-Warning "Skipping agent '$name' (no model: line found)."
            continue
        }
        $snapshot += [pscustomobject]@{ agent = $name; model = $current }
    }
    if ($snapshot.Count -eq 0) { return }

    # Snapshot lands on disk BEFORE the first edit, so a crash mid-rewrite is recoverable.
    $snapshot | ConvertTo-Json | Set-Content -Path $script:ModelBackupFile -Encoding UTF8

    $changed = 0
    foreach ($name in $script:ModelAgentNames) {
        if (-not $Plan.Agents.ContainsKey($name)) { continue }
        $path = Get-AgentModelPath $name
        if (-not (Test-Path $path)) { continue }
        $want = $Plan.Agents[$name]
        if ((Read-AgentModel $path) -eq $want) { continue }
        if (Write-AgentModel -Path $path -Tier $want) { $changed++ }
    }
    Write-Host ("   Applied '{0}': session={1}, {2} agent file(s) retuned." -f `
                $Plan.Name, $Plan.Session, $changed) -ForegroundColor DarkGray
}

function Resolve-ModelProfileRequest {
    # Matches -ModelProfile against the profile keys/names, case-insensitively. An
    # unmatched value is an error, not a silent fallback: running the whole session on
    # the wrong tier is worse than not running it.
    param([string]$Requested)
    $all = Get-ModelProfiles
    $hit = $all | Where-Object { $_.Key -ieq $Requested -or $_.Name -ieq $Requested }
    if (-not $hit) {
        $keys = ($all | ForEach-Object { $_.Key }) -join ', '
        throw "-ModelProfile '$Requested' is not a profile. Available: $keys"
    }
    return @($hit)[0]
}

if (-not (Get-Command New-MenuBack -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot 'menu-common.ps1')
}

function Select-ModelProfile {
    # Menu (or -ModelProfile / -NonInteractive to skip it). Always restores a leftover
    # snapshot first, so a killed previous run can't leak its tiers into this one.
    param(
        [string]$Requested,          # -ModelProfile: skips the menu
        [switch]$NonInteractive,     # scheduled runs: take the default, no menu
        [switch]$CanGoBack           # false when every menu before this one was skipped
    )

    if (Test-Path $script:ModelBackupFile) {
        Write-Host "   Found agent models left over from an interrupted run - restoring first." -ForegroundColor Yellow
        [void](Restore-ModelProfile -Quiet)
    }

    $all = Get-ModelProfiles
    if ($Requested) { return Resolve-ModelProfileRequest -Requested $Requested }
    if ($NonInteractive) { return $all[0] }

    Write-Host ""
    Write-Host "  Which models should this session run on?" -ForegroundColor Cyan
    Write-Host ""
    Write-Host ("   {0,-3} {1,-13} {2,-9} {3}" -f "#", "profile", "session", "what it means") -ForegroundColor DarkGray
    for ($i = 0; $i -lt $all.Count; $i++) {
        $p = $all[$i]
        $session = if ($p.Session) { $p.Session } else { "-" }
        Write-Host ("   {0,-3} {1,-13} {2,-9} {3}" -f ($i + 1), $p.Name, $session, $p.Blurb)
    }
    if ($CanGoBack) { Write-MenuBackHint "back to the previous menu" }
    Write-Host ""
    Write-Host "   The profile also retunes .claude/agents/*.md for this session and puts them back at the end." -ForegroundColor DarkGray
    # Enter confirms the typed profile; there is no implicit default. Falling through to
    # 'Balanced' on an empty line would quietly change what the whole session costs.
    Write-Host ("   Type a number (1-{0}) or a profile name, then press Enter to confirm." -f $all.Count) -ForegroundColor DarkGray

    for ($try = 1; $try -le 5; $try++) {
        # With stdin redirected (no terminal) Read-Host returns nothing at EOF, and
        # (Read-Host ...).Trim() would throw a null-method error before the attempt
        # counter can report anything useful. Via a variable, [string]$null is "".
        $raw = Read-Host "   Profile"
        $answer = ([string]$raw).Trim()
        if (-not $answer) {
            Write-Host ("   Type a number (1-{0}) or a profile name - then press Enter." -f $all.Count) -ForegroundColor Yellow
            continue
        }
        if ($CanGoBack -and (Test-MenuBackAnswer $answer)) { return New-MenuBack }
        if ($answer -match '^\d+$') {
            $n = [int]$answer
            if ($n -ge 1 -and $n -le $all.Count) { return $all[$n - 1] }
            Write-Host ("   Out of range (there are {0} profiles)." -f $all.Count) -ForegroundColor Yellow
            continue
        }
        $hit = $all | Where-Object { $_.Key -ieq $answer -or $_.Name -ieq $answer }
        if ($hit) { return @($hit)[0] }
        Write-Host "   '$answer' is not a profile number or name." -ForegroundColor Yellow
    }
    throw "No valid model profile after 5 attempts."
}
