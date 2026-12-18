# setup.ps1
# Interactive setup of the orchestrator's connection to Azure DevOps.
#
# It asks for the three variables the loop cannot run without, in this order:
#   1) ADO_PAT      - the Personal Access Token
#   2) ADO_ORG      - the organization (the segment after dev.azure.com/)
#   3) ADO_PROJECTS - EVERY project inside that organization the loop may act in. It lists
#                     what the PAT can see and you pick one, several or all of them; the
#                     first pick is also written as ADO_PROJECT, the primary one that the
#                     pipelines' variable group and the single-project paths read.
# Then it shows a review table with the current value, the new value and what is about to
# change for each one, and only writes the project's .env after you confirm.
#
# Each of the three questions offers to KEEP what .env already holds - answer Enter or K - so
# changing only the project never means pasting the PAT again. A value that literally is `keep`
# can be typed quoted ("keep"); the normalizers strip the quotes.
#
# Everything else in .env (the optional variables and the comments) is preserved: the three
# lines are replaced in place, and any that is missing is appended. The previous file is
# copied to .env.bak first.
#
# Run (Windows PowerShell 5.1, or PowerShell 7 on either platform):
#   powershell -ExecutionPolicy Bypass -File .\.claude\commands\setup.ps1   # Windows
#   pwsh -File ./.claude/commands/setup.ps1                                 # macOS (pwsh 7)
#   ...\setup.ps1 -ShowPat    # the review table prints the PAT instead of masking it
#   ...\setup.ps1 -NoTest     # skips the connection test at the end
#
# After saving it calls `ado.py repos --all --with-queue`, so you leave the script knowing
# whether the three values actually authenticate - the PAT can be valid and still lack the
# scopes the loop needs.

param(
    [switch]$ShowPat,   # print the PAT in the review table instead of masking it
    [switch]$NoTest     # don't run the connection test after saving
)

$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'python-resolve.ps1')

# Windows PowerShell 5.1 has no $IsWindows (it cannot run anywhere else); PowerShell 7 defines
# it on every platform. This expression is true on both Windows hosts and false on macOS, and
# it gates the two Windows-only behaviours further down (the User/Machine environment check
# and the CRLF line endings in .env).
$OnWindows   = ($PSVersionTable.PSEdition -ne 'Core') -or $IsWindows

$ProjectDir  = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$EnvFile     = Join-Path $ProjectDir ".env"
$BackupFile  = Join-Path $ProjectDir ".env.bak"
# Written to .env in this order. ADO_PROJECTS is the list; ADO_PROJECT is its first entry,
# kept because the pipelines and every "one project" path still read that name.
$Keys        = @('ADO_PAT', 'ADO_ORG', 'ADO_PROJECTS', 'ADO_PROJECT')

# --------------------------------------------------------------------------------------
# .env reading / writing
# --------------------------------------------------------------------------------------

function Read-EnvValues {
    # Current value of each key in .env (empty string when absent or blank).
    param([string]$Path)
    $values = @{}
    foreach ($k in $Keys) { $values[$k] = "" }
    if (-not (Test-Path $Path)) { return $values }
    foreach ($line in (Get-Content -LiteralPath $Path)) {
        if ($line -match '^\s*#') { continue }
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') {
            $name = $matches[1]
            if ($Keys -contains $name) {
                $values[$name] = $matches[2].Trim('"').Trim("'")
            }
        }
    }
    return $values
}

function Save-EnvValues {
    # Replaces the three lines in place and appends the ones that were missing. Comments,
    # ordering and every other variable in the file survive untouched.
    param([string]$Path, [hashtable]$Values)

    $lines = @()
    if (Test-Path $Path) { $lines = @(Get-Content -LiteralPath $Path) }

    $written = @{}
    foreach ($k in $Keys) { $written[$k] = $false }

    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^\s*#') { continue }
        if ($lines[$i] -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=') {
            $name = $matches[1]
            if ($Keys -contains $name) {
                $lines[$i] = "$name=$($Values[$name])"
                $written[$name] = $true
            }
        }
    }

    $missing = @($Keys | Where-Object { -not $written[$_] })
    if ($missing.Count -gt 0) {
        if ($lines.Count -eq 0) {
            $lines += "# Orchestrator secrets. This file is in .gitignore - it is never committed."
        } elseif ($lines[-1].Trim()) {
            $lines += ""
        }
        foreach ($k in $missing) { $lines += "$k=$($Values[$k])" }
    }

    # UTF-8 without BOM: ado.py reads this file line by line and a BOM would ride along
    # with the first key it finds. The line ending follows the platform (CRLF on Windows, LF
    # on macOS) so the file reads naturally in a local editor; both parsers accept either.
    $enc = New-Object System.Text.UTF8Encoding($false)
    $nl  = if ($OnWindows) { "`r`n" } else { "`n" }
    [System.IO.File]::WriteAllText($Path, (($lines -join $nl) + $nl), $enc)
}

# --------------------------------------------------------------------------------------
# Input
# --------------------------------------------------------------------------------------

function Get-PlainText {
    # Reads back what Read-Host -AsSecureString collected. NetworkCredential is the one
    # conversion that behaves identically on Windows PowerShell 5.1 and on PowerShell 7 for
    # macOS; the Marshal/BSTR dance this replaced is Windows-shaped and adds nothing here
    # (the value goes straight into a file we are about to write anyway).
    param([System.Security.SecureString]$Secure)
    if (-not $Secure -or $Secure.Length -eq 0) { return "" }
    return (New-Object System.Net.NetworkCredential('', $Secure)).Password
}

function Format-Masked {
    # Shows only the last 4 characters, so the review is meaningful without printing a token.
    param([string]$Value)
    if (-not $Value) { return "(empty)" }
    if ($Value.Length -le 4) { return ("*" * $Value.Length) }
    return ("*" * 12) + $Value.Substring($Value.Length - 4)
}

function Format-ForDisplay {
    param([string]$Key, [string]$Value)
    if (-not $Value) { return "(empty)" }
    if ($Key -eq 'ADO_PAT' -and -not $script:RevealPat) { return (Format-Masked $Value) }
    return $Value
}

$script:KeepAnswers = @('k', 'keep')

function Test-KeepAnswer {
    # True when the answer is the explicit "keep the current value" one. It is tested on the RAW
    # input, before any quote stripping, so a value that really is `keep` can still be typed as
    # "keep" (with the quotes) - the normalizers unquote it back to keep.
    param([string]$Raw)
    if (-not $Raw) { return $false }
    return ($script:KeepAnswers -contains $Raw.Trim().ToLowerInvariant())
}

function Show-KeepOption {
    # The "what is already in .env, and how to keep it" line, printed above a question that has
    # a current value. Changing only the project should not cost a new PAT, so the option is
    # spelled out at every question instead of living in the prompt's hint alone.
    param([string]$Key, [string]$Current)
    if (-not $Current) { return }
    Write-Host ("       Current value: {0}" -f (Format-ForDisplay $Key $Current)) -ForegroundColor DarkGray
    Write-Host  "       [Enter] or [K] keeps it - type a new value only to replace it." -ForegroundColor DarkGray
}

function Resolve-OrgInput {
    # Accepts the organization name or a pasted URL: https://dev.azure.com/finperiti-ai/...
    # (and the old https://finperiti-ai.visualstudio.com form).
    param([string]$Raw)
    $v = $Raw.Trim().Trim('"').Trim("'").TrimEnd('/')
    if ($v -match '^https?://dev\.azure\.com/([^/]+)') { return $matches[1] }
    if ($v -match '^https?://([^.]+)\.visualstudio\.com') { return $matches[1] }
    if ($v -match '^https?://') { return "" }
    return $v
}

function Resolve-ProjectInput {
    # Accepts the project name or a pasted URL: https://dev.azure.com/org/Experiments/...
    # URL-encoded names (a project with a space) are decoded.
    param([string]$Raw)
    $v = $Raw.Trim().Trim('"').Trim("'").TrimEnd('/')
    if ($v -match '^https?://dev\.azure\.com/[^/]+/([^/]+)') {
        return [System.Uri]::UnescapeDataString($matches[1])
    }
    if ($v -match '^https?://[^.]+\.visualstudio\.com/([^/]+)') {
        return [System.Uri]::UnescapeDataString($matches[1])
    }
    if ($v -match '^https?://') { return "" }
    return $v
}

function Read-Secret {
    # Typing is hidden. Enter - or K - keeps the value already in .env, when there is one: the
    # PAT outlives an org/project change, so it never has to be pasted again to make one.
    param([string]$Prompt, [string]$Current)
    $hint = if ($Current) { " [Enter or K = keep the current one]" } else { "" }
    while ($true) {
        $secure = Read-Host "   $Prompt$hint" -AsSecureString
        $value  = (Get-PlainText $secure).Trim()
        if ($Current -and (-not $value -or (Test-KeepAnswer $value))) {
            Write-Host ("   Keeping the current PAT ({0})." -f (Format-ForDisplay 'ADO_PAT' $Current)) -ForegroundColor DarkGray
            return $Current
        }
        if (-not $value) {
            Write-Host "   The PAT cannot be empty." -ForegroundColor Yellow
            continue
        }
        return $value
    }
}

function Read-Field {
    param([string]$Prompt, [string]$Current, [scriptblock]$Normalizer)
    $hint = if ($Current) { " [Enter or K = keep the current one]" } else { "" }
    while ($true) {
        $raw = Read-Host "   $Prompt$hint"
        if ($Current -and (-not $raw -or -not $raw.Trim() -or (Test-KeepAnswer $raw))) {
            Write-Host ("   Keeping {0}." -f $Current) -ForegroundColor DarkGray
            return $Current
        }
        if (-not $raw -or -not $raw.Trim()) {
            Write-Host "   This value cannot be empty." -ForegroundColor Yellow
            continue
        }
        $value = & $Normalizer $raw
        if (-not $value) {
            Write-Host "   Could not read a value from that. Type the name, or paste the full Azure DevOps URL." -ForegroundColor Yellow
            continue
        }
        return $value
    }
}

function Get-OrgProjects {
    # Every project the PAT can see, asked with the answers given so far rather than with
    # what .env holds - the whole point of the question is that .env is about to change.
    # Returns @() on any failure: the org or the PAT can still be wrong at this point, and
    # the answer to that is to let you type the names, not to stop the setup.
    param([string]$Pat, [string]$Org)
    $savedPat, $savedOrg = $env:ADO_PAT, $env:ADO_ORG
    try {
        $env:ADO_PAT = $Pat
        $env:ADO_ORG = $Org
        Push-Location $ProjectDir
        try {
            $raw = & (Get-PythonCmd) "scripts/ado.py" "projects" "--all" "--names-only" 2>$null
            if ($LASTEXITCODE -ne 0) { return @() }
        } finally { Pop-Location }
        return @($raw | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
    } catch {
        return @()
    } finally {
        $env:ADO_PAT = $savedPat
        $env:ADO_ORG = $savedOrg
    }
}

function Resolve-ProjectList {
    # A typed answer -> the normalized ';' separated list. Accepts names, pasted URLs, and
    # any mix of ';' and ',' between them. Returns "" when nothing usable was typed.
    param([string]$Raw)
    $out = @()
    foreach ($part in ($Raw -split '[;,]')) {
        $v = Resolve-ProjectInput $part
        if ($v -and ($out -notcontains $v)) { $out += $v }
    }
    return ($out -join ';')
}

function Read-Projects {
    # The project list, chosen from what the organization actually has when that can be
    # read, and typed by hand when it cannot. Multi-select, because the whole point is that
    # the loop is set up for several at once.
    param([string]$Pat, [string]$Org, [string]$Current)

    $available = Get-OrgProjects -Pat $Pat -Org $Org
    if ($available.Count -eq 0) {
        Write-Host "       (could not list the organization's projects - type the names instead," -ForegroundColor DarkGray
        Write-Host "        separated by ';'. The connection test at the end will tell you if" -ForegroundColor DarkGray
        Write-Host "        one of them is wrong.)" -ForegroundColor DarkGray
        return (Read-Field -Prompt "ADO_PROJECTS" -Current $Current -Normalizer { param($r) Resolve-ProjectList $r })
    }

    $chosen = @($Current -split ';' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    Write-Host ""
    for ($i = 0; $i -lt $available.Count; $i++) {
        $mark = if ($chosen -contains $available[$i]) { "*" } else { " " }
        Write-Host ("       {0} {1,-3} {2}" -f $mark, ($i + 1), $available[$i]) -ForegroundColor DarkGray
    }
    Write-Host ("         {0,-3} {1}" -f "a", ("all projects (the {0} above)" -f $available.Count)) -ForegroundColor DarkGray
    if ($chosen.Count -gt 0) {
        Write-Host ("       * = already in .env. [Enter] or [K] keeps: {0}" -f ($chosen -join ', ')) -ForegroundColor DarkGray
    }
    Write-Host "       Pick with numbers (1,3 or 1-3), 'a' for all, or type the names." -ForegroundColor DarkGray
    Write-Host "       The FIRST one you pick becomes the primary project (ADO_PROJECT)." -ForegroundColor DarkGray

    while ($true) {
        $hint = if ($Current) { " [Enter or K = keep the current ones]" } else { "" }
        $raw = ([string](Read-Host "   ADO_PROJECTS$hint")).Trim()
        if ($Current -and (-not $raw -or (Test-KeepAnswer $raw))) {
            Write-Host ("   Keeping {0}." -f $Current) -ForegroundColor DarkGray
            return $Current
        }
        if (-not $raw) {
            Write-Host "   Pick at least one project." -ForegroundColor Yellow
            continue
        }
        if ($raw -ieq 'a' -or $raw -ieq 'all') { return ($available -join ';') }

        # Numbers keep the order you typed them in - that order decides the primary.
        $picked, $bad = @(), $null
        $looksNumeric = $true
        foreach ($part in ($raw -split '[,;\s]+' | Where-Object { $_ })) {
            if ($part -match '^(\d+)\s*-\s*(\d+)$') {
                $from = [int]$matches[1]; $to = [int]$matches[2]
                if ($from -gt $to) { $t = $from; $from = $to; $to = $t }
                foreach ($n in $from..$to) {
                    if ($n -lt 1 -or $n -gt $available.Count) { $bad = "$n"; break }
                    if ($picked -notcontains $available[$n - 1]) { $picked += $available[$n - 1] }
                }
            } elseif ($part -match '^\d+$') {
                $n = [int]$part
                if ($n -lt 1 -or $n -gt $available.Count) { $bad = $part }
                elseif ($picked -notcontains $available[$n - 1]) { $picked += $available[$n - 1] }
            } else {
                $looksNumeric = $false
                break
            }
            if ($bad) { break }
        }
        if ($bad) {
            Write-Host ("   Out of range: {0} (there are {1} projects)." -f $bad, $available.Count) -ForegroundColor Yellow
            continue
        }
        if (-not $looksNumeric) {
            # Typed names. Checked against the real list, but a name that is not in it is a
            # warning rather than a refusal: the PAT may simply not see that project yet.
            $typed = Resolve-ProjectList $raw
            if (-not $typed) {
                Write-Host "   Could not read a project name from that." -ForegroundColor Yellow
                continue
            }
            $unknown = @($typed -split ';' | Where-Object { $available -notcontains $_ })
            if ($unknown.Count -gt 0) {
                Write-Host ("   Not in this organization's list: {0}. Keeping it anyway - the" -f ($unknown -join ', ')) -ForegroundColor Yellow
                Write-Host  "   connection test at the end will say whether it answers." -ForegroundColor Yellow
            }
            return $typed
        }
        if ($picked.Count -gt 0) { return ($picked -join ';') }
        Write-Host "   Nothing selected." -ForegroundColor Yellow
    }
}

function Read-AllFields {
    param([hashtable]$Current)
    Write-Host ""
    Write-Host "  1/3  ADO_PAT" -ForegroundColor Cyan
    Write-Host "       Azure DevOps -> User settings -> Personal access tokens." -ForegroundColor DarkGray
    Write-Host "       Scopes: Work Items (RW & manage), Code (RW), Pull Request Contribute," -ForegroundColor DarkGray
    Write-Host "               Project and Team (RW & manage), Build (Read & execute)." -ForegroundColor DarkGray
    Write-Host "       What you type is not echoed." -ForegroundColor DarkGray
    Show-KeepOption -Key 'ADO_PAT' -Current $Current['ADO_PAT']
    $pat = Read-Secret -Prompt "ADO_PAT" -Current $Current['ADO_PAT']

    Write-Host ""
    Write-Host "  2/3  ADO_ORG" -ForegroundColor Cyan
    Write-Host "       The organization: the segment after dev.azure.com/ in the URL." -ForegroundColor DarkGray
    Write-Host "       You can paste the whole URL - the name is extracted from it." -ForegroundColor DarkGray
    Show-KeepOption -Key 'ADO_ORG' -Current $Current['ADO_ORG']
    $org = Read-Field -Prompt "ADO_ORG" -Current $Current['ADO_ORG'] -Normalizer { param($r) Resolve-OrgInput $r }

    Write-Host ""
    Write-Host "  3/3  ADO_PROJECTS" -ForegroundColor Cyan
    Write-Host "       Every project in that organization the loop may act in - it looks for" -ForegroundColor DarkGray
    Write-Host "       work items, opens PRs and hunts bugs in all of them. Pick one, several" -ForegroundColor DarkGray
    Write-Host "       or all; a session narrows the list down again in its own first menu." -ForegroundColor DarkGray
    Show-KeepOption -Key 'ADO_PROJECTS' -Current $Current['ADO_PROJECTS']
    $projects = Read-Projects -Pat $pat -Org $org -Current $Current['ADO_PROJECTS']

    # ADO_PROJECT is not asked separately: it is the first of the list. Two questions for one
    # answer is how the two end up disagreeing, and then the pipelines run against a project
    # the menus never offer.
    $primary = @($projects -split ';')[0]
    return @{ ADO_PAT = $pat; ADO_ORG = $org; ADO_PROJECTS = $projects; ADO_PROJECT = $primary }
}

# --------------------------------------------------------------------------------------
# Review
# --------------------------------------------------------------------------------------

function Show-Review {
    param([hashtable]$Current, [hashtable]$New, [string]$Path)

    $rows = @()
    foreach ($k in $Keys) {
        $status =
            if (-not $Current[$k])           { "NEW" }
            elseif ($Current[$k] -ceq $New[$k]) { "unchanged" }
            else                              { "REPLACED" }
        $rows += [pscustomobject]@{
            Key     = $k
            Before  = (Format-ForDisplay $k $Current[$k])
            After   = (Format-ForDisplay $k $New[$k])
            Status  = $status
        }
    }

    Write-Host ""
    Write-Host "  Review before writing" -ForegroundColor Cyan
    Write-Host ""
    Write-Host ("   {0,-13} {1,-28} {2,-28} {3}" -f "Variable", "Current", "New value", "Change") -ForegroundColor DarkGray
    Write-Host ("   " + ("-" * 84)) -ForegroundColor DarkGray
    foreach ($r in $rows) {
        $color = switch ($r.Status) {
            "NEW"      { "Green" }
            "REPLACED" { "Yellow" }
            default    { "DarkGray" }
        }
        Write-Host ("   {0,-13} {1,-28} {2,-28} {3}" -f $r.Key, $r.Before, $r.After, $r.Status) -ForegroundColor $color
    }
    Write-Host ("   " + ("-" * 84)) -ForegroundColor DarkGray
    Write-Host "   File: $Path" -ForegroundColor DarkGray
    if (Test-Path $Path) {
        Write-Host "   The previous file is copied to .env.bak (gitignored, like .env)." -ForegroundColor DarkGray
    } else {
        Write-Host "   The file does not exist yet and will be created." -ForegroundColor DarkGray
    }
    Write-Host "   Everything else in .env (optional variables, comments) is kept as is." -ForegroundColor DarkGray
}

function Confirm-Review {
    param([hashtable]$Current, [hashtable]$New, [string]$Path)
    while ($true) {
        Show-Review -Current $Current -New $New -Path $Path
        Write-Host ""
        $patToggle = if ($script:RevealPat) { "hide the PAT" } else { "show the PAT" }
        Write-Host "   [S] save and configure   [E] enter the values again   [P] $patToggle   [C] cancel" -ForegroundColor DarkGray
        $answer = (Read-Host "   Choice [Enter = save]").Trim()
        if (-not $answer -or $answer -ieq 's') { return 'save' }
        if ($answer -ieq 'e') { return 'edit' }
        if ($answer -ieq 'c') { return 'cancel' }
        if ($answer -ieq 'p') { $script:RevealPat = -not $script:RevealPat; continue }
        Write-Host "   Type S, E, P or C." -ForegroundColor Yellow
    }
}

# --------------------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------------------

$script:RevealPat = [bool]$ShowPat

Write-Host ""
Write-Host "  Orchestrator setup - connection to Azure DevOps" -ForegroundColor Cyan
Write-Host "  Three answers are required: ADO_PAT, ADO_ORG and the list of projects." -ForegroundColor DarkGray
Write-Host "  Nothing is written until you confirm the review at the end." -ForegroundColor DarkGray
Write-Host "  Target: $EnvFile" -ForegroundColor DarkGray

$current = Read-EnvValues -Path $EnvFile
$already = @($Keys | Where-Object { $current[$_] })
if ($already.Count -gt 0) {
    Write-Host ""
    Write-Host ("  Already set in .env: {0}." -f ($already -join ', ')) -ForegroundColor DarkGray
    Write-Host  "  Each question offers to keep what is there: answer [Enter] or [K] to leave it alone." -ForegroundColor DarkGray
    Write-Host  "  So pointing the loop at another project costs one answer - the PAT is kept with a K." -ForegroundColor DarkGray
}

while ($true) {
    $new = Read-AllFields -Current $current
    $decision = Confirm-Review -Current $current -New $new -Path $EnvFile
    if ($decision -eq 'save')   { break }
    if ($decision -eq 'cancel') {
        Write-Host ""
        Write-Host "  Cancelled. $EnvFile was not touched." -ForegroundColor Yellow
        Write-Host ""
        exit 0
    }
    # 'edit' falls through and asks for the three values again.
}

if (Test-Path $EnvFile) { Copy-Item -LiteralPath $EnvFile -Destination $BackupFile -Force }
Save-EnvValues -Path $EnvFile -Values $new

Write-Host ""
Write-Host "  Saved to $EnvFile" -ForegroundColor Green

# The current shell too, so `ado.py` works right after this without reopening the terminal.
foreach ($k in $Keys) { Set-Item -Path "env:$k" -Value $new[$k] }

# ado.py lets the real environment win over .env, so a value left over at the User/Machine
# level would quietly override what we just wrote in every NEW terminal.
#
# Windows only: the User and Machine scopes are a Windows registry concept and asking for them
# on macOS is meaningless (the .NET call is not supported there). A macOS shell only shadows
# .env from a profile file, which no API can enumerate - the warning below cannot be produced
# for it, so the check is skipped rather than faked.
$shadowed = @()
if ($OnWindows) {
    foreach ($k in $Keys) {
        foreach ($scope in @('User', 'Machine')) {
            $v = [Environment]::GetEnvironmentVariable($k, $scope)
            if ($v -and $v -cne $new[$k]) { $shadowed += "$k ($scope)" }
        }
    }
}
if ($shadowed.Count -gt 0) {
    Write-Host ""
    Write-Host "  WARNING: these variables also exist in the Windows environment with a different value:" -ForegroundColor Yellow
    Write-Host ("           {0}" -f ($shadowed -join ', ')) -ForegroundColor Yellow
    Write-Host "           ado.py reads the environment BEFORE .env, so the old value wins in a new" -ForegroundColor Yellow
    Write-Host "           terminal. Remove it there, or this setup has no effect outside this shell." -ForegroundColor Yellow
}

if ($NoTest) {
    Write-Host ""
    Write-Host "  Connection test skipped (-NoTest)." -ForegroundColor DarkGray
    Write-Host ""
    exit 0
}

Write-Host ""
Write-Host "  Testing the connection (ado.py repos --all --with-queue)..." -ForegroundColor Cyan
Push-Location $ProjectDir
try {
    $raw = & (Get-PythonCmd) "scripts/ado.py" "repos" "--all" "--with-queue" 2>&1
    $code = $LASTEXITCODE
} finally {
    Pop-Location
}

if ($code -ne 0) {
    Write-Host ""
    Write-Host "  The values were saved, but Azure DevOps refused the call:" -ForegroundColor Red
    Write-Host ("  " + (($raw | Out-String).Trim())) -ForegroundColor Red
    Write-Host ""
    Write-Host "  Usual causes: expired PAT, PAT missing a scope, or the wrong org/project name." -ForegroundColor DarkGray
    Write-Host "  Run this script again to correct them (.env.bak holds the previous file)." -ForegroundColor DarkGray
    Write-Host ""
    exit 1
}

$repos = @()
try { $repos = @((($raw -join "`n") | ConvertFrom-Json)) } catch { }

$projectNames = @($new['ADO_PROJECTS'] -split ';' | Where-Object { $_ })
Write-Host ""
Write-Host ("  Connected to {0} - {1} project(s), {2} repo(s) visible." -f
            $new['ADO_ORG'], $projectNames.Count, $repos.Count) -ForegroundColor Green
# Grouped by project: with several of them a flat list of repo names says nothing about
# which board a repo answers to, and two projects can hold the same name.
foreach ($proj in $projectNames) {
    $mine = @($repos | Where-Object { -not $_.project -or $_.project -ieq $proj })
    $ready = ($mine | ForEach-Object { if ($null -ne $_.ai_ready) { $_.ai_ready } else { 0 } } |
              Measure-Object -Sum).Sum
    if (-not $ready) { $ready = 0 }
    $mark = if ($proj -ieq $new['ADO_PROJECT']) { " (primary)" } else { "" }
    Write-Host ("     {0}{1}: {2} repo(s), {3} ai-ready" -f $proj, $mark, $mine.Count, $ready) -ForegroundColor Green
    foreach ($r in $mine) {
        $queue = if ($null -ne $r.ai_ready) { $r.ai_ready } else { "?" }
        Write-Host ("       {0,-34} {1} ai-ready" -f $r.name, $queue) -ForegroundColor DarkGray
    }
}

Write-Host ""
Write-Host "  Ready. Next steps:" -ForegroundColor Cyan
Write-Host "     Windows: powershell -ExecutionPolicy Bypass -File .\.claude\commands\cycle.ps1" -ForegroundColor DarkGray
Write-Host "     macOS:   pwsh -File ./.claude/commands/cycle.ps1" -ForegroundColor DarkGray
Write-Host "     (the full loop: repo menu, PR triage, fixing and hunting)" -ForegroundColor DarkGray
Write-Host ""
Write-Host "  The approval gate is per repo and is created on the first cycle.ps1 pass," -ForegroundColor DarkGray
Write-Host "  or by hand: scripts/ado policy-ensure --repo <name>" -ForegroundColor DarkGray
Write-Host ""
