# cycle.ps1
# Self-feeding Azure DevOps cycle.
#
# It starts by asking WHAT YOU WANT TO WORK ON, because the rest of the menus depend on the
# answer (see session-select.ps1):
#
#   Pick issue(s)  a list of the board's open work items; you choose ONE OR SEVERAL and the
#                  session runs the loop on exactly those, one pass per item, in the order you
#                  picked them ('b' in that list comes back to this first menu). The items name
#                  their own repos, so the repo, run-mode and pass-count menus have nothing
#                  left to ask - each pass is gate + /next-issue <id> and then the session
#                  ends. Only the model menu is still asked.
#   Pick a repo    the session this script has always run, described below: repos, then a
#                  run mode, then a pass count, and the QUEUE decides which items get done.
#
# THE REPO PATH, in full. It asks WHICH REPOS this session should work on (a numbered menu
# of the project's repos, with the ai-ready count next to each). The answer scopes the whole
# session: the queue, the PR triage and the bug hunt only ever touch the repos you picked.
# Then it asks WHAT to run (the run mode), and HOW MANY PASSES: 0 = no limit (loop until you
# stop it), N = N passes. A pass always covers every selected repo, so N passes is N loops
# on each of them. A full pass is:
#   0) policy-ensure -> guarantees the approval gate (min-approvers) on the target branches
#   1) pr-triage     -> acts on the HUMAN votes: approved -> merged, rejected -> back to queue
#   2) /next-issue   -> next ai-ready item OF THE SELECTED REPOS; implements it, opens a PR
#   3) /hunt-bugs    -> one hunt per selected repo; every finding becomes an ai-ready item
# Step 3 feeds step 2, so the cycle restarts on its own.
#
# The run mode picks which of those steps a pass runs (see mode-select.ps1):
#   full    all four - the default, and the only self-feeding one
#   issues  0,1,2 - drains the selected repos' ai-ready queue and files nothing new. It
#           stops on its own when no ready item is left, whatever the pass count says.
#   hunt    3 only - the gate and the triage are off because a hunt opens no PR. Nothing
#           in the session implements what it files; the queue only grows.
#
# The pass count is a hard stop: the moment the loop has run it, the script prints a final
# line and exits (0 = every pass ran, 1 = a pass threw). It never waits for the PRs it left
# open - the vote is asynchronous, and a later run reads it back in step 1. Only 'no limit'
# (0) keeps going, and only Ctrl+C ends that one.
#
# APART FROM THAT MENU, NOTHING BLOCKS. The only human act is the vote on a PR in Azure Repos:
#   Approve -> auto-complete merges it, and the merge closes the work item
#   Reject  -> the next pass abandons the PR and returns the item to ai-ready, so the loop
#              redoes the change (the rejection is recorded on the item and read back)
#
# Run (the flags below are the same on both platforms; only the launcher differs):
#   powershell -ExecutionPolicy Bypass -File .\.claude\commands\cycle.ps1   # Windows
#   pwsh -File ./.claude/commands/cycle.ps1                                 # macOS (pwsh 7)
#   ...\cycle.ps1 -Issue 42              # work ADO-42 and nothing else, no menu but the models
#   ...\cycle.ps1 -Issue 42,ADO-43       # those two items, one pass each, in that order
#   ...\cycle.ps1 -Repo qrcodegenerator,AIagentTask   # pick up front, no menu
#   ...\cycle.ps1 -AllRepos              # every repo, no menu (scheduled/unattended runs)
#   ...\cycle.ps1 -Once                  # a single pass
#   ...\cycle.ps1 -Loops 3               # 3 passes (3 loops on each selected repo), no menu
#   ...\cycle.ps1 -Loops 0               # no limit, no menu
#   ...\cycle.ps1 -Mode issues           # only drain the queue, no menu (also: full | hunt)
#   ...\cycle.ps1 -IdleSeconds 900       # 15 min between passes
#   ...\cycle.ps1 -WatchedOnly           # only offer the repos in ado-repo-map.json
#   ...\cycle.ps1 -LocalValidate         # also post an AI review comment on the open PRs
#   ...\cycle.ps1 -ModelProfile economy  # pick the models up front, no menu
#
# The menus need a terminal. A scheduled run must pass -Repo or -AllRepos (which also pick
# the repo path at the first menu and silence the mode, pass-count and model menus: without
# -Mode it means the full cycle, without -Loops/-Once it means "no limit", and without
# -ModelProfile it means Balanced). -Issue picks the other path, and it is unattended too:
# with it, only the items you named are worked, one pass each.
#
# Requires: `claude` logged in and ADO_PAT / ADO_ORG / ADO_PROJECT in the project's .env.
# The PAT needs Work Items (RW), Code (RW), Pull Request Contribute and, for step 0,
# Project and Team (RW) - that last one is what lets it create the branch policy.

param(
    [string[]]$Project = @(),      # projects for this session (name, repeatable or one
                                   # ';'-separated list); skips the project menu. Must be
                                   # projects setup.ps1 recorded in ADO_PROJECTS.
    [switch]$AllProjects,          # every configured project, no menu (scheduled runs)
    [string[]]$Issue = @(),        # work item ids (42, ADO-42, repeatable): work exactly
                                   # these, one pass each in the order given, repos taken
                                   # from the items. Skips every menu but the model one, and
                                   # cannot be combined with the flags below - they belong to
                                   # the repo path.
    [string[]]$Repo = @(),         # repos for this session (URL or name); skips the menu
    [switch]$AllRepos,             # every repo, no menu (use this for scheduled runs)
    [string]$Mode = "",            # full | issues | hunt; skips the run-mode menu
    [switch]$Once,                 # a single pass (same as -Loops 1)
    [int]$Loops = -1,              # passes to run; 0 = no limit. -1 (default) = ask
    [switch]$WatchedOnly,          # only ado-repo-map.json's repos (default: every repo)
    [switch]$LocalValidate,        # posts an AI review comment on the open loop PRs (no vote)
    [switch]$SkipPolicy,           # doesn't touch branch policies (see the warning in step 0)
    [switch]$SkipHunt,             # only drains the queue, doesn't look for new work
                                   # (kept for older call sites; -Mode issues is the menu's)
    [int]$MinApprovers = 1,        # approvals required to merge
    [int]$IdleSeconds = 0,         # pause between passes
    [string]$ModelProfile = ""     # balanced | economy | max | cli-default; skips the menu
)

# ----------------------- CONFIG -----------------------
# Derived from this script's own location (.claude/commands/cycle.ps1 -> two levels up), never
# hardcoded: a drive letter here is what used to pin the loop to one Windows machine. This
# resolves in any clone, on Windows and on macOS alike.
$ProjectDir   = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$EnvFile      = Join-Path $ProjectDir ".env"
$ClaudeCmd    = "claude"
$ClaudeFlags  = @("--dangerously-skip-permissions")
$BranchPrefix = "ado-"          # /work-issue's branch pattern
# ------------------------------------------------------

. (Join-Path $PSScriptRoot 'python-resolve.ps1')
. (Join-Path $PSScriptRoot 'claude-stream.ps1')
. (Join-Path $PSScriptRoot 'menu-common.ps1')
. (Join-Path $PSScriptRoot 'project-select.ps1')
. (Join-Path $PSScriptRoot 'session-select.ps1')
. (Join-Path $PSScriptRoot 'issue-select.ps1')
. (Join-Path $PSScriptRoot 'repo-select.ps1')
. (Join-Path $PSScriptRoot 'mode-select.ps1')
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
# ADO_PROJECTS is the list of projects the loop may act in; ADO_PROJECT is the primary one.
# Either alone is enough to start - ado.py derives the other from it.
$missing = @('ADO_PAT','ADO_ORG') | Where-Object { -not (Get-Item "env:$_" -ErrorAction SilentlyContinue) }
if (-not $env:ADO_PROJECT -and -not $env:ADO_PROJECTS) { $missing += 'ADO_PROJECT (or ADO_PROJECTS)' }
if ($missing) {
    Write-Error "Missing variables: $($missing -join ', '). Put them in $EnvFile (see .env.example)."
    exit 1
}

function Write-Log($msg, $color = "Gray") {
    Write-Host "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $msg" -ForegroundColor $color
}

function Select-LoopCount {
    # Third menu, after the repo and the run-mode ones: how many passes to run. A pass
    # always covers every selected repo (the queue step drains their shared queue, the hunt
    # step hunts each one), so N passes is N loops on each selected repo. 0 = no limit.
    param([int]$RepoCount, $RunMode, [switch]$CanGoBack)

    Write-Host ""
    Write-Host ("  How many loops of '{0}' should this session run?" -f $RunMode.Name) -ForegroundColor Cyan
    Write-Host ""
    Write-Host "   0    no limit - keeps looping until you stop it (Ctrl+C)" -ForegroundColor DarkGray
    Write-Host ("   N    N loops on each of the {0} selected repo(s) (one pass covers them all)" -f $RepoCount) -ForegroundColor DarkGray
    if ($RunMode.DrainQueue) {
        Write-Host "        this mode also stops early, the moment the queue runs out of ready items" -ForegroundColor DarkGray
    }
    if ($CanGoBack) { Write-MenuBackHint "back to the run-mode menu" }
    Write-Host ""
    # 0 is a typed answer like any other; Enter only confirms what you typed. An empty
    # line asks again instead of starting an unlimited session by accident.
    Write-Host "   Type a number (0 for no limit), then press Enter to confirm." -ForegroundColor DarkGray

    for ($try = 1; $try -le 5; $try++) {
        # With stdin redirected (no terminal) Read-Host returns nothing at EOF, and
        # (Read-Host ...).Trim() would throw a null-method error before the attempt
        # counter can report anything useful. Via a variable, [string]$null is "".
        $raw = Read-Host "   Loops"
        $answer = ([string]$raw).Trim()
        if (-not $answer) {
            Write-Host "   Type a number - 0 for no limit - then press Enter." -ForegroundColor Yellow
            continue
        }
        if ($CanGoBack -and (Test-MenuBackAnswer $answer)) { return New-MenuBack }
        if ($answer -match '^\d+$') { return [int]$answer }
        Write-Host "   '$answer' is not a number (use 0 for no limit)." -ForegroundColor Yellow
    }
    throw "No valid loop count after 5 attempts."
}

function Test-QueueHasWork {
    # Is there an ai-ready item left in this session's repos? --peek does NOT claim, so
    # asking costs nothing and cannot steal the item from the /next-issue that follows.
    # LOOP_REPOS already scopes it, so an item in an unselected repo answers "no".
    # On any failure it answers $true: a broken query must not end the session silently.
    $out = & (Get-PythonCmd) scripts/ado.py next --peek 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "Could not peek at the queue - running the pass anyway."
        return $true
    }
    $first = @($out | Where-Object { $_ -and $_.Trim() })
    if ($first.Count -eq 0) { return $true }
    return ($first[0].Trim() -ne "NONE")
}

function Set-RepoShape($repos) {
    # The project-wide policies guard refs/heads/dev and refs/heads/integrations in every
    # repo, present and future - but a policy on a branch the repo does not have guards
    # nothing. This creates the branches so the gate has something to bite on.
    #
    # It runs on every pass because Azure DevOps fires no "repository created" event: a repo
    # made in the portal is only ever noticed by a sweep like this one. It is idempotent, so
    # the normal outcome is that it does nothing at all.
    #
    # Order matters: this MUST run before Set-ApprovalGate. policy-ensure targets `dev` when
    # it exists and the repo default otherwise, so gating before the branches exist would
    # aim the policy at the wrong branch.
    foreach ($repo in $repos) {
        $out = & (Get-PythonCmd) scripts/ado.py repo-init --repo $repo
        try {
            $res = ($out -join "`n") | ConvertFrom-Json
            if ($res.actions -and $res.actions.Count -gt 0) {
                Write-Log "repo shape: $($res.repository) -> $($res.actions -join ', ')" "Green"
            }
            if ($res.rejected -and $res.rejected.PSObject.Properties.Count -gt 0) {
                foreach ($p in $res.rejected.PSObject.Properties) {
                    Write-Warning "repo-init $($res.repository): $($p.Name) - $($p.Value)"
                }
            }
        } catch { Write-Log "repo-init: $out" "DarkGray" }
    }
}

function Set-ApprovalGate($repos) {
    # The loop opens PRs with auto-complete: without a blocking min-approvers policy, ADO
    # would merge them the instant they open and your Approve/Reject would never be asked
    # for. ado.py pr also refuses to arm auto-complete when the gate is missing, so skipping
    # this step doesn't merge anything unreviewed - it just leaves PRs open forever.
    foreach ($repo in $repos) {
        $out = & (Get-PythonCmd) scripts/ado.py policy-ensure --repo $repo --min-approvers $MinApprovers
        if ($LASTEXITCODE -ne 0) {
            Write-Warning "No approval gate on $repo - its PRs will stay open until you complete them by hand."
            continue
        }
        try {
            $res = ($out -join "`n") | ConvertFrom-Json
            if ($res.created) {
                Write-Log "gate created: $($res.repository)/$($res.branch) (>= $($res.min_approvers) approval)" "Green"
            } else {
                Write-Log "gate already in place: $($res.repository)/$($res.branch)" "DarkGray"
            }
        } catch { Write-Log "policy-ensure: $out" "DarkGray" }
    }
}

function Invoke-PrTriage($repos) {
    # The human vote is the whole gate. Approved gets merged (auto-complete usually beat us
    # to it), rejected gets abandoned and the work item returns to ai-ready - which is why
    # this runs BEFORE /next-issue: a rejected item can be retried in this same pass.
    # Scoped to the selected repos: a session must not merge or abandon a PR elsewhere.
    $cmdArgs = @("scripts/ado.py", "pr-triage", "--branch-prefix", $BranchPrefix,
                 "--complete-approved")
    foreach ($r in $repos) { $cmdArgs += @("--repo", $r) }
    $out = & (Get-PythonCmd) @cmdArgs
    if ($LASTEXITCODE -ne 0) { Write-Warning "pr-triage reported failures (see above)." }
    if (-not $out) { return }
    try { $res = ($out -join "`n") | ConvertFrom-Json } catch { Write-Log ($out -join "`n") "DarkGray"; return }

    foreach ($m in @($res.merged))   { Write-Log "merged !$($m.pull_request_id) in $($m.repository) (approved by $($m.approved_by -join ', '))" "Green" }
    foreach ($r in @($res.requeued)) { Write-Log "rejected by $($r.rejected_by -join ', ') -> !$($r.pull_request_id) abandoned, item(s) $($r.work_items -join ', ') back to ai-ready" "Yellow" }
    foreach ($p in @($res.pending))  { Write-Log "waiting for your vote: !$($p.pull_request_id) $($p.url)" "Cyan" }
    foreach ($w in @($res.waiting_for_author)) { Write-Log "marked 'waiting for author': !$($w.pull_request_id) $($w.url)" "Yellow" }
    # Listed but not triaged: a rejected PR in there was neither abandoned nor requeued.
    foreach ($s in @($res.skipped_repositories)) { Write-Log "NOT triaged: $($s.repository) could not be listed ($($s.error))" "Red" }
}

# ---- what this session is about (the FIRST menu, and the one that shapes the rest) ----
# The command line can already have answered it: -Issue is the picked-items path, while
# -Repo/-AllRepos/-Mode only mean anything on the repo path. Mixing them is refused rather
# than resolved by precedence - a run that quietly ignored half of what you typed is worse
# than one that does not start.
$RepoPathFlags = (($Repo -and $Repo.Count -gt 0) -or $AllRepos -or $Mode)
$IssueRequested = @($Issue | Where-Object { ([string]$_).Trim() })
# The project menu is the one step both paths share, so -Project/-AllProjects combine with
# either. A run that named its repos or its items has nobody at the keyboard for it either.
$ProjectsUnattended = ($RepoPathFlags -or $IssueRequested.Count -gt 0)
$KindRequested = ""
if ($IssueRequested.Count -gt 0) {
    if ($RepoPathFlags) {
        Write-Error ("-Issue works the work items you name and takes their repos from the items " +
                     "themselves; -Repo, -AllRepos and -Mode belong to the repo path. Pass one or the other.")
        exit 1
    }
    $KindRequested = 'issue'
} elseif ($RepoPathFlags) {
    $KindRequested = 'repo'
}

# ---- the session menus: one step list, walked forwards and backwards ----
# Every menu below is read-only - nothing is claimed, no tag moves, no policy is written
# until the first pass starts - so `b` can walk back through any of them for free. The steps
# are held in a list rather than run one after another because that is what makes "back"
# possible at all: each one records whether it actually asked a question, and `b` returns to
# the last step that did (a menu the command line already answered is not asked again, and
# going back to it would be a dead end you could not leave).
#
#   project -> what to work on -> issue list | repo list -> run mode -> pass count -> models
#
# The issue path skips the three middle steps: choosing the items already decided the repos,
# the mode and the pass count.
$TargetIssues = @()
$Selected     = @()
$SessionKind  = $null
$IssueMode    = $false
$RunMode      = $null
$MaxPasses    = $Loops
$ModelPlan    = $null
$Projects     = @()
$Unattended   = $false

# Which steps put a question on screen. `b` at step N returns to the last one of these
# before N; at the first of them it says so instead, because there is nothing behind it.
$AskedSteps = New-Object System.Collections.Generic.List[string]
function Set-MenuAsked([string]$Step, [bool]$Asked) {
    if ($Asked) { if (-not $AskedSteps.Contains($Step)) { [void]$AskedSteps.Add($Step) } }
    else { [void]$AskedSteps.Remove($Step) }
}
function Test-MenuCanGoBack([string]$Step) {
    # True when some earlier step asked something. The list is in the order the steps ran.
    $i = $AskedSteps.IndexOf($Step)
    if ($i -lt 0) { return $AskedSteps.Count -gt 0 }
    return $i -gt 0
}

$MenuOrder = @('projects', 'kind', 'work', 'mode', 'loops', 'models')
$MenuStep = 0
Push-Location $ProjectDir
try {
    while ($MenuStep -lt $MenuOrder.Count) {
        $stepName = $MenuOrder[$MenuStep]
        $goBack = $false

        switch ($stepName) {

            'projects' {
                # Which Azure DevOps projects this session may touch. Exported as
                # LOOP_PROJECTS, which every ado.py call honours - including the ones the
                # subagents make. With a single project configured there is nothing to ask
                # and the step passes straight through.
                $available = Get-AdoProjects
                if (-not $available -or $available.Count -eq 0) {
                    Write-Error ("No project configured. Run setup.ps1, or set ADO_PROJECTS " +
                                 "in $EnvFile (see .env.example).")
                    exit 1
                }
                Set-MenuAsked 'projects' ($available.Count -gt 1 -and
                                          -not ($Project -and $Project.Count -gt 0) -and -not $AllProjects)
                $Projects = @(Select-AdoProjects -Available $available -Requested $Project `
                                                 -All:$AllProjects -NonInteractive:$ProjectsUnattended)
                if (-not $Projects -or $Projects.Count -eq 0) { Write-Error "No project selected."; exit 1 }
                Set-LoopProjectScope $Projects
            }

            'kind' {
                # Issue path or repo path. Answered already by -Issue / -Repo / -AllRepos /
                # -Mode, in which case it is not a menu and `b` skips over it.
                Set-MenuAsked 'kind' (-not $KindRequested)
                $answer = Select-SessionKind -Requested $KindRequested -CanGoBack:(Test-MenuCanGoBack 'kind')
                if (Test-MenuBack $answer) { $goBack = $true; break }
                $SessionKind = $answer
                $IssueMode = ($SessionKind.Key -eq 'issue')
            }

            'work' {
                if ($IssueMode) {
                    # `ado.py list` claims nothing and moves no tag, so browsing the board
                    # here is free: an item is only claimed later, by the /next-issue of its
                    # own pass.
                    Set-MenuAsked 'work' ($IssueRequested.Count -eq 0)
                    $Picked = Select-AdoIssues -Available (Get-AdoIssues) -Requested $IssueRequested
                    if ($Picked.Back) { $goBack = $true; break }
                    $TargetIssues = @($Picked.Issues)
                    # The union of every repo the picked items name - including all of an
                    # integration item's (Target-Repos:), since `ado.py next` demands ALL of
                    # them in scope and would otherwise refuse the very item this session was
                    # started for.
                    $Selected = @(Get-IssueRepoScope -Issues $TargetIssues)
                } else {
                    $available = Get-AdoRepos -AllRepos:(-not $WatchedOnly)
                    if (-not $available -or $available.Count -eq 0) {
                        Write-Error ("No repo found in {0}. Check the project selection, or " +
                                     "ado-repo-map.json if you passed -WatchedOnly." -f
                                     (($Projects | ForEach-Object { $_.name }) -join ', '))
                        exit 1
                    }
                    Set-MenuAsked 'work' (-not ($Repo -and $Repo.Count -gt 0) -and -not $AllRepos -and
                                          ($available.Count -gt 1 -or (Test-MenuCanGoBack 'work')))
                    # @(): a function returning a ONE-element array unrolls it to a bare
                    # object on the way out, and a PSCustomObject has no .Count - which is
                    # what used to make a single-repo session print "0 selected repo(s)".
                    $answer = Select-AdoRepos -Available $available -Requested $Repo -All:$AllRepos `
                                              -CanGoBack:(Test-MenuCanGoBack 'work')
                    if (Test-MenuBack $answer) { $goBack = $true; break }
                    $Selected = @($answer)
                }
                if (-not $Selected -or $Selected.Count -eq 0) { Write-Error "No repo selected."; exit 1 }
                # Every ado.py call in this session - including the ones the subagents make
                # inside /next-issue and /hunt-bugs - is limited to these repos. On the issue
                # path those are the repos the picked items resolve to, which is also what
                # keeps the loop from wandering off the items you chose.
                Set-LoopRepoScope $Selected
                # A run that skipped the menus from the command line is the unattended path:
                # nobody is there to answer the ones below either, so each falls back to its
                # default.
                $Unattended = if ($IssueMode) { $IssueRequested.Count -gt 0 }
                              else { (($Repo -and $Repo.Count -gt 0) -or $AllRepos) }
            }

            'mode' {
                # What a pass runs. The issue path does not get a say: choosing the items
                # already decided it (see Get-SingleIssueRunMode for which steps that leaves
                # on, and why).
                if ($IssueMode) {
                    $RunMode = Get-SingleIssueRunMode -Identifiers @($TargetIssues | ForEach-Object { $_.identifier })
                    Set-MenuAsked 'mode' $false
                    break
                }
                Set-MenuAsked 'mode' (-not $Mode -and -not $Unattended)
                $answer = Select-RunMode -Requested $Mode -NonInteractive:$Unattended `
                                         -CanGoBack:(Test-MenuCanGoBack 'mode')
                if (Test-MenuBack $answer) { $goBack = $true; break }
                $RunMode = $answer
            }

            'loops' {
                # How many passes. The issue path is not asked at all: the pass count IS the
                # number of items you picked, one each. A further pass would find every one
                # of them already claimed and already delivered, and 'no limit' would never
                # end - so -Loops and -Once are refused there rather than reinterpreted.
                Set-MenuAsked 'loops' $false
                if ($IssueMode) {
                    if ($Once -or $Loops -ge 0) {
                        Write-Warning ("-Loops/-Once do not apply when issues are selected: running one pass per " +
                                       "selected item ({0})." -f $TargetIssues.Count)
                    }
                    $MaxPasses = $TargetIssues.Count
                    break
                }
                if ($Once) { $MaxPasses = 1; break }
                if ($Loops -ge 0) { $MaxPasses = $Loops; break }
                if ($Unattended) { $MaxPasses = 0; break }
                Set-MenuAsked 'loops' $true
                $answer = Select-LoopCount -RepoCount $Selected.Count -RunMode $RunMode `
                                           -CanGoBack:(Test-MenuCanGoBack 'loops')
                if (Test-MenuBack $answer) { $goBack = $true; break }
                $MaxPasses = [int]$answer
            }

            'models' {
                # Same unattended rule as the pass count: a run that already skipped the repo
                # menu has nobody to answer, so it takes the default profile. The profile sets
                # the session's --model AND retunes .claude/agents/*.md; the finally at the
                # end of the script puts those files back.
                Set-MenuAsked 'models' (-not $ModelProfile -and -not $Unattended)
                $answer = Select-ModelProfile -Requested $ModelProfile -NonInteractive:$Unattended `
                                              -CanGoBack:(Test-MenuCanGoBack 'models')
                if (Test-MenuBack $answer) { $goBack = $true; break }
                $ModelPlan = $answer
            }
        }

        if ($goBack) {
            # Back to the last step that actually asked something, skipping the ones the
            # command line answered - and clearing this step from the list, so a second `b`
            # keeps walking backwards instead of bouncing between two menus.
            Set-MenuAsked $stepName $false
            $target = -1
            for ($i = $MenuStep - 1; $i -ge 0; $i--) {
                if ($AskedSteps.Contains($MenuOrder[$i])) { $target = $i; break }
            }
            if ($target -lt 0) {
                Write-Host "   There is no earlier menu to go back to." -ForegroundColor Yellow
                continue
            }
            $MenuStep = $target
            continue
        }
        $MenuStep++
    }
} catch {
    Write-Error $_.Exception.Message
    exit 1
} finally {
    Pop-Location
}

$RepoUrls = @($Selected | ForEach-Object { $_.repo_url })
$IssueIds = @($TargetIssues | ForEach-Object { $_.identifier })

# ---- what all of that added up to, printed once, in the order it was asked ----
if ($Projects.Count -gt 1) {
    Write-Log ("Session projects: {0} -> {1}" -f $Projects.Count,
               (($Projects | ForEach-Object { $_.name }) -join ', ')) "Cyan"
} else {
    Write-Log ("Project: {0}" -f $Projects[0].name) "Cyan"
}
if ($IssueMode) {
    Write-Log ("Session items: {0}, one pass each, in this order:" -f $TargetIssues.Count) "Cyan"
    for ($i = 0; $i -lt $TargetIssues.Count; $i++) {
        $it = $TargetIssues[$i]
        Write-Log ("   {0}. {1} [{2}] {3}" -f ($i + 1), $it.identifier, $it.state, $it.title) "Cyan"
    }
    Write-Log ("Session scope: {0} (from the items)" -f
               (($Selected | ForEach-Object { $_.name }) -join ' + ')) "Cyan"
} else {
    Write-Log ("Session scope: {0} repo(s) -> {1}" -f $Selected.Count,
               (($Selected | ForEach-Object { $_.name }) -join ', ')) "Cyan"
}

# -SkipHunt predates the menu; honour it as "no hunt step" whatever the mode says.
$DoPolicy = ($RunMode.Policy -and -not $SkipPolicy)
$DoTriage = $RunMode.Triage
$DoIssues = $RunMode.Issues
$DoHunt   = ($RunMode.Hunt -and -not $SkipHunt)
if (-not ($DoIssues -or $DoHunt)) {
    Write-Error "Mode '$($RunMode.Key)' with the flags given leaves a pass with nothing to do."
    exit 1
}
$StepTotal = @(@($DoPolicy, $DoTriage, $DoIssues, $DoHunt) | Where-Object { $_ }).Count
Write-Log ("Mode: {0} -> {1}" -f $RunMode.Name, $RunMode.Steps) "Cyan"

if ($IssueMode) {
    Write-Log ("Loops: {0} pass(es) -> one per selected item ({1}) and nothing else." -f
               $MaxPasses, ($IssueIds -join ', ')) "Cyan"
} elseif ($MaxPasses -eq 0) {
    Write-Log "Loops: no limit (Ctrl+C to stop)." "Cyan"
} else {
    Write-Log ("Loops: {0} pass(es) -> {0} loop(s) on each of the {1} selected repo(s)." -f $MaxPasses, $Selected.Count) "Cyan"
}
if ($RunMode.DrainQueue) {
    Write-Log "This mode also ends the session as soon as the queue has no ready item left." "Cyan"
}

Set-ModelProfile $ModelPlan
$ClaudeFlags += (Get-ModelFlags $ModelPlan)
Write-Log ("Models: profile '{0}' (session: {1})." -f $ModelPlan.Name,
           $(if ($ModelPlan.Session) { $ModelPlan.Session } else { "CLI default" })) "Cyan"

# What step 2 actually sends. `/next-issue` with no argument reads the top of the ai-ready
# queue; with an id it works that exact item instead, and everything after the pick (claim,
# implement, test, review, PR, `finish --tag ai-in-review`) is the same command and the same
# closing steps - which is why the issue path reuses it rather than calling /work-issue,
# whose caller is the one responsible for releasing the item at the end.
# On the issue path this is per-pass (pass n works the nth item you picked), so the loop body
# below recomputes both lines; these are the repo path's, which never change.
$IssuePrompt = "/next-issue"
$IssueStepNote = "queue limited to the selected repos"

$n = 0
$Drained = $false
$EndReason = ""     # why the session ended; printed once, right before the script exits
$Failures  = 0      # passes that threw; decides the exit code a scheduler reads
try {
do {
    $n++
    # The loop counter, shown the same way as the step counter and repeated on EVERY step
    # line: a pass takes minutes of streamed `claude` output, so a header printed once
    # scrolls away and a bounded session looks like it is running forever.
    # 'inf' is what an unlimited session (0 in the menu) shows instead of a total.
    $label = if ($MaxPasses -gt 0) { "$n/$MaxPasses" } else { "$n/inf" }
    # One pass per picked item, in the order they were picked: pass n is item n, and the
    # header names it - with several items selected, "LOOP [2/3]" alone would not say which.
    $CurrentIssue = if ($IssueMode) { $TargetIssues[$n - 1] } else { $null }
    if ($CurrentIssue) {
        $IssuePrompt = "/next-issue $($CurrentIssue.id)"
        $IssueStepNote = "the item you picked, $($CurrentIssue.identifier)"
        Write-Log ("===== LOOP [$label] ($($RunMode.Name): {0} {1}) =====" -f
                   $CurrentIssue.identifier, $CurrentIssue.title) "Cyan"
    } else {
        Write-Log "===== LOOP [$label] ($($RunMode.Name)) =====" "Cyan"
    }

    Push-Location $ProjectDir
    try {
        # On the issue path only the current item's repo(s) need the gate this pass; the
        # others get theirs on the pass that opens their PR. LOOP_REPOS still covers them all.
        $repos = if ($CurrentIssue) {
            @(Get-IssueRepoScope -Issues @($CurrentIssue) | ForEach-Object { $_.repo_url })
        } else { $RepoUrls }
        $step = 0

        # 0) the branches the gate names, then the gate itself. Both before any PR is opened.
        if ($DoPolicy) {
            $step++
            Write-Log "LOOP [$label]  STEP $step/$StepTotal  ->  approval gate on $($repos.Count) repo(s)" "Green"
            Set-RepoShape $repos
            Set-ApprovalGate $repos
        }

        # 1) act on the human votes from the previous pass. It runs BEFORE the queue step so
        # a rejected item, back to ai-ready, can be retried in this same pass.
        if ($DoTriage) {
            $step++
            Write-Log "LOOP [$label]  STEP $step/$StepTotal  ->  PR triage (human votes)" "Green"
            Invoke-PrTriage $repos
        }

        # 2) implement the next ready item and open its PR. LOOP_REPOS makes `ado.py next`
        # skip any ai-ready item whose target repo is outside this session's selection.
        if ($DoIssues) {
            # In a queue-draining mode, ask first: /next-issue is a whole `claude` run, and
            # spending one to be told the queue is empty is the thing this mode avoids. The
            # peek sits AFTER the triage on purpose - that step can requeue a rejected item.
            if ($RunMode.DrainQueue -and -not (Test-QueueHasWork)) {
                Write-Log "No ai-ready item left in the selected repo(s) - the queue is drained." "Cyan"
                $Drained = $true
            } else {
                $step++
                Write-Log "LOOP [$label]  STEP $step/$StepTotal  ->  $IssuePrompt ($IssueStepNote)" "Green"
                [void](Invoke-ClaudeStreaming -Prompt $IssuePrompt -ClaudeCmd $ClaudeCmd -ExtraFlags $ClaudeFlags)
            }
        }

        # optional: an AI review comment so you have something to read before voting.
        # --no-vote on purpose: the vote is yours, and this identity authored the PR.
        if ($LocalValidate -and $DoIssues -and -not $Drained) {
            Write-Log "LOOP [$label]  STEP ${step}b  ->  AI review comment on the open PRs (no vote)" "Green"
            & (Get-PythonCmd) scripts/validate_pr_ado.py --no-vote
            if ($LASTEXITCODE -ne 0) { Write-Warning "validate_pr_ado.py exited $LASTEXITCODE." }
        }

        # 3) hunt each selected repo; every finding is filed against the repo it was found in
        if ($DoHunt) {
            $step++
            Write-Log "LOOP [$label]  STEP $step/$StepTotal  ->  /hunt-bugs on $($repos.Count) selected repo(s) (findings created as ai-ready)" "Green"
            $env:HUNTER_ALWAYS_READY = "1"
            $hunted = 0
            foreach ($repo in $repos) {
                $hunted++
                Write-Log "LOOP [$label]  STEP $step/$StepTotal  ->  /hunt-bugs [$hunted/$($repos.Count)] $repo" "Green"
                $code = Invoke-ClaudeStreaming -Prompt "/hunt-bugs $repo" -ClaudeCmd $ClaudeCmd -ExtraFlags $ClaudeFlags
                if ($code -ne 0) { Write-Warning "Hunt on $repo exited $code." }
            }
        }
    } catch {
        $Failures++
        Write-Warning "Pass $n failed: $($_.Exception.Message)"
    } finally {
        Pop-Location
    }

    $remaining = if ($MaxPasses -gt 0) { $MaxPasses - $n } else { -1 }
    if ($DoIssues) {
        Write-Log "LOOP [$label] done. Vote on the open PRs when you can - nothing here waits for you." "Cyan"
    } else {
        Write-Log "LOOP [$label] done. Whatever it filed is queued as ai-ready for a later run." "Cyan"
    }
    if ($Drained) {
        $EndReason = "queue drained"
        Write-Log "Nothing ready left to work on. Ending the session after $n loop(s)." "Cyan"
        break
    }
    if ($MaxPasses -gt 0 -and $n -ge $MaxPasses) {
        if ($IssueMode) {
            $EndReason = "worked $($IssueIds -join ', ')"
            Write-Log ("{0} {1} been through the loop. This session was about those items only - stopping." -f
                       ($IssueIds -join ', '),
                       $(if ($IssueIds.Count -eq 1) { "has" } else { "have all" })) "Cyan"
        } else {
            $EndReason = "ran the $MaxPasses loop(s) asked for"
            Write-Log "Reached the $MaxPasses loop(s) asked for. Nothing else to do - stopping." "Cyan"
        }
        break
    }
    # Says out loud that the session IS bounded and where it is - the reason a header
    # printed once per pass isn't enough is that a pass buries it under minutes of output.
    if ($remaining -gt 0) {
        Write-Log "$remaining loop(s) left in this session." "DarkGray"
    } else {
        Write-Log "No loop limit set for this session (Ctrl+C to stop)." "DarkGray"
    }
    if ($IdleSeconds -gt 0) {
        Write-Log "Sleeping $IdleSeconds s." "Gray"
        Start-Sleep -Seconds $IdleSeconds
    }
# The bound is in the loop condition too, not only in the break above: a bounded session
# ends here even if a future edit adds a path that skips the break. 0 = no limit, and only
# that case relies on Ctrl+C.
} while ($MaxPasses -le 0 -or $n -lt $MaxPasses)
} finally {
    # The agent files are committed; never leave a session's tiers behind in them. If this
    # is skipped anyway (hard kill), the snapshot on disk lets the next run restore them.
    [void](Restore-ModelProfile)
}

# ---- the session is over: say so and END THE SCRIPT ----
# The loop above is the whole job, so once it has run its passes nothing else should happen:
# no extra menu, no waiting on the PRs that are open (the vote is asynchronous by design).
# The explicit exit is what stops the script instead of falling through to whatever follows,
# and it hands a scheduler a status: 0 = every pass ran, 1 = at least one pass threw.
if (-not $EndReason) { $EndReason = "loop ended" }
Write-Log ("Session finished: {0} loop(s) run ({1})." -f $n, $EndReason) "Cyan"
if ($Failures -gt 0) {
    Write-Log "$Failures of the $n loop(s) failed - see the warnings above." "Yellow"
}
if ($DoIssues) {
    Write-Log "Any PR still open just needs your vote; this session no longer touches it." "DarkGray"
}
exit $(if ($Failures -gt 0) { 1 } else { 0 })
