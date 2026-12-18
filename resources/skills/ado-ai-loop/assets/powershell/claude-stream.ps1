# claude-stream.ps1
# Shared helper so the watcher scripts show LIVE progress in the terminal instead of
# going silent until a task is done. It runs `claude -p` in streaming mode
# (--output-format stream-json --verbose) and pretty-prints each event as it arrives:
# session start, every tool call, each tool result, and the final summary.
#
# Dot-source it from a script in this folder:
#     . (Join-Path $PSScriptRoot 'claude-stream.ps1')
# then call:  $code = Invoke-ClaudeStreaming -Prompt "/next-issue" -ClaudeCmd $ClaudeCmd -ExtraFlags $ClaudeFlags

function Get-ClaudeToolSummary {
    param($name, $toolInput)
    if (-not $toolInput) { return '' }
    switch ($name) {
        'Bash'  { $c = [string]$toolInput.command; if ($c.Length -gt 120) { $c = $c.Substring(0,120) + '...' }; return ": $c" }
        'Read'  { return ": $($toolInput.file_path)" }
        'Write' { return ": $($toolInput.file_path)" }
        'Edit'  { return ": $($toolInput.file_path)" }
        'Grep'  { return ": /$($toolInput.pattern)/" }
        'Glob'  { return ": $($toolInput.pattern)" }
        'Task'  { return ": $($toolInput.description)" }
        default { return '' }
    }
}

function Write-ClaudeEvent {
    param([string]$Line)
    if (-not $Line) { return }
    $ts = Get-Date -Format 'HH:mm:ss'
    $evt = $null
    try { $evt = $Line | ConvertFrom-Json -ErrorAction Stop } catch { }
    if (-not $evt) {
        # Non-JSON line (a plain log/warning from the CLI) — show it dimmed.
        $t = $Line.Trim()
        if ($t) { Write-Host "         $t" -ForegroundColor DarkGray }
        return
    }
    switch ($evt.type) {
        'system' {
            if ($evt.subtype -eq 'init') {
                Write-Host "[$ts] * session started (model: $($evt.model))" -ForegroundColor Cyan
            }
        }
        'assistant' {
            foreach ($block in $evt.message.content) {
                if ($block.type -eq 'text') {
                    $txt = [string]$block.text
                    if ($txt.Trim()) { Write-Host "[$ts]   $($txt.Trim())" -ForegroundColor Gray }
                } elseif ($block.type -eq 'tool_use') {
                    $sum = Get-ClaudeToolSummary $block.name $block.input
                    Write-Host "[$ts]   -> $($block.name)$sum" -ForegroundColor Yellow
                }
            }
        }
        'user' {
            foreach ($block in $evt.message.content) {
                if ($block.type -eq 'tool_result') {
                    $txt = ($block.content | Out-String).Trim()
                    if ($txt.Length -gt 160) { $txt = $txt.Substring(0,160) + '...' }
                    if ($txt) { Write-Host "[$ts]      .. $txt" -ForegroundColor DarkGray }
                }
            }
        }
        'result' {
            $dur = if ($evt.duration_ms) { [math]::Round($evt.duration_ms / 1000, 1) } else { '?' }
            Write-Host "[$ts] * done (${dur}s, turns: $($evt.num_turns))" -ForegroundColor Green
            if ($evt.result -and ([string]$evt.result).Trim()) {
                Write-Host ([string]$evt.result).Trim() -ForegroundColor White
            }
        }
    }
}

function Invoke-ClaudeStreaming {
    param(
        [Parameter(Mandatory = $true)][string]$Prompt,
        [string]$ClaudeCmd = 'claude',
        [string[]]$ExtraFlags = @()
    )
    # stream-json emits one JSON event per line as the agent works; verbose keeps the
    # intermediate messages. The pipeline prints each line the moment it arrives.
    $callArgs = @('-p', $Prompt, '--output-format', 'stream-json', '--verbose') + $ExtraFlags
    & $ClaudeCmd @callArgs 2>&1 | ForEach-Object { Write-ClaudeEvent -Line ([string]$_) }
    return $LASTEXITCODE
}
