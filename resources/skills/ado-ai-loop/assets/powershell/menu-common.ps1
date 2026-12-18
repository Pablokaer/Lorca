# menu-common.ps1
# Shared helper: the one thing every menu in this folder has to agree on - what "go back"
# looks like.
#
# The session menus are a chain (project -> what to work on -> issues/repos -> mode ->
# loops -> models), and until this existed only the issue list could send you back: a wrong
# turn anywhere else meant Ctrl+C and starting the whole run over. Each menu now offers `b`,
# returns the marker below when you type it, and cycle.ps1 walks its step list backwards.
#
# The marker is an object rather than a magic string ('b', -1, $null) because the menus
# return every shape there is - a run mode object, an array of repos, an int, $null for
# "nothing selected". Any sentinel value one of them could legitimately return would be
# indistinguishable from a real answer in at least one of the others.
#
# Dot-source it from a script in this folder:
#     . (Join-Path $PSScriptRoot 'menu-common.ps1')
# then:
#     if (Test-MenuBack $answer) { ... }        # in the caller
#     if ($answer -ieq 'b') { return New-MenuBack }   # in the menu

function New-MenuBack {
    # What a menu returns when you type 'b'. Nothing has been claimed or changed at that
    # point: every menu in the chain is read-only until cycle.ps1 starts a pass.
    [pscustomobject]@{ MenuBack = $true }
}

function Test-MenuBack {
    # True when a menu answered "go back". Tolerates the array PowerShell wraps a single
    # object into on the way out of @(...), which is how the repo menu's answer arrives.
    param($Value)
    if ($null -eq $Value) { return $false }
    if ($Value -is [array]) {
        if ($Value.Count -ne 1) { return $false }
        $Value = $Value[0]
    }
    if ($Value -isnot [psobject]) { return $false }
    $prop = $Value.PSObject.Properties['MenuBack']
    return ($null -ne $prop) -and [bool]$prop.Value
}

function Write-MenuBackHint {
    # The 'b' row, worded the same in every menu so it reads as one control, not five.
    param([string]$What = "back to the previous menu")
    Write-Host ("   {0,-3} {1}" -f "b", "$What (nothing has been claimed or changed yet)") -ForegroundColor DarkGray
}

function Test-MenuBackAnswer {
    # Is what the user typed the "go back" answer? Kept here so the spelling ('b', 'back')
    # cannot drift between menus.
    param([string]$Answer)
    return ($Answer -ieq 'b' -or $Answer -ieq 'back')
}
