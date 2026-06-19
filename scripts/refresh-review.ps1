# Daily AI-Manager review refresh + outcome recorder.
# Runs headless Claude Code to regenerate ai-manager-review.json, then appends a
# one-line verdict to refresh-history.jsonl so the dashboard can show, per day,
# whether the refresh succeeded and — if not — why. Days the SCHEDULED TASK never
# fired (battery/asleep/logged-out) can't be recorded here (this script never runs
# on those days); the server gap-fills them from the timeline.
$ErrorActionPreference = 'Stop'

$root        = Split-Path -Parent $PSScriptRoot          # repo root (scripts\..)
$promptFile  = Join-Path $PSScriptRoot 'refresh-review-prompt.txt'
$reviewFile  = Join-Path $root         'ai-manager-review.json'
$logFile     = Join-Path $PSScriptRoot 'last-refresh.log'
$historyFile = Join-Path $PSScriptRoot 'refresh-history.jsonl'

$start  = Get-Date
$before = if (Test-Path $reviewFile) { (Get-Item $reviewFile).LastWriteTime } else { [datetime]::MinValue }

# Resolve the CLI even when Task Scheduler hands us a thin PATH.
$claude = (Get-Command claude -ErrorAction SilentlyContinue).Source
if (-not $claude) { $claude = Join-Path $env:USERPROFILE '.local\bin\claude.exe' }

$status = 'failed'; $reason = ''
try {
  if (-not (Test-Path $claude)) { throw "claude CLI not found (looked on PATH and $claude)" }

  Get-Content -Raw $promptFile |
    & $claude -p --permission-mode acceptEdits --allowedTools Bash Read Write Edit WebSearch *>> $logFile
  $code  = $LASTEXITCODE
  $after = if (Test-Path $reviewFile) { (Get-Item $reviewFile).LastWriteTime } else { [datetime]::MinValue }

  if ($code -eq 0 -and $after -gt $before) {
    $status = 'ok'
    $grade  = try { (Get-Content -Raw $reviewFile | ConvertFrom-Json).overall.grade } catch { $null }
    $reason = if ($grade) { "Review updated (grade $grade)." } else { 'Review updated.' }
  }
  elseif ($code -ne 0) {
    $reason = "claude exited with code $code - see last-refresh.log."
  }
  else {
    $reason = 'claude ran but ai-manager-review.json was not rewritten - see last-refresh.log.'
  }
}
catch {
  $reason = $_.Exception.Message
}

$utf8 = New-Object System.Text.UTF8Encoding($false)  # no BOM (Node's JSON.parse chokes on a BOM)

$rec = [ordered]@{
  date   = $start.ToString('yyyy-MM-dd')
  ts     = $start.ToString('o')
  status = $status
  reason = $reason
}
[System.IO.File]::AppendAllText($historyFile, ($rec | ConvertTo-Json -Compress) + "`r`n", $utf8)

# --- "Why didn't it run" snapshot from the Task Scheduler event log. ---
# Captures launch-condition / missed-start / start-failure events for THIS task, keyed by
# day, so the dashboard can show the real reason a refresh was skipped (battery, asleep,
# not logged on...). Requires the operational log to be enabled:
#   wevtutil sl Microsoft-Windows-TaskScheduler/Operational /e:true
$eventsFile = Join-Path $PSScriptRoot 'refresh-events.json'
$taskPath   = '\Claude Usage - AI Manager Review'
$idReason   = @{
  332 = 'Did not launch: a start condition was not met (e.g. on battery power, or required idle).'
  329 = 'Stopped: the computer switched to battery power.'
  331 = 'Stopped: the computer switched to battery power.'
  134 = 'Missed its scheduled start (computer was off or asleep at run time).'
  101 = 'Failed to start.'
  103 = 'Action failed to start.'
  203 = 'Action failed.'
}
try {
  $evts = Get-WinEvent -FilterHashtable @{
    LogName   = 'Microsoft-Windows-TaskScheduler/Operational'
    Id        = @(332, 329, 331, 134, 101, 103, 203)
    StartTime = $start.AddDays(-14)
  } -ErrorAction Stop

  $byDate = [ordered]@{}
  foreach ($e in ($evts | Sort-Object TimeCreated)) {
    $x  = [xml]$e.ToXml()
    $tn = ($x.Event.EventData.Data | Where-Object { $_.Name -eq 'TaskName' }).'#text'
    if ($tn -ne $taskPath) { continue }
    $msg = if ($e.Message) { (($e.Message -split "`r?`n")[0]).Trim() } else { $idReason[[int]$e.Id] }
    if (-not $msg) { $msg = "Task Scheduler event $($e.Id)." }
    $byDate[$e.TimeCreated.ToString('yyyy-MM-dd')] = [ordered]@{
      date = $e.TimeCreated.ToString('yyyy-MM-dd'); reason = $msg; eventId = [int]$e.Id
    }
  }
  [System.IO.File]::WriteAllText($eventsFile, (ConvertTo-Json -InputObject @($byDate.Values) -Depth 4), $utf8)
}
catch {
  # No matching events (log empty/disabled) -> leave any existing snapshot, or seed an empty one
  # so the server falls back to its generic "did not run" reason without a missing-file error.
  if (-not (Test-Path $eventsFile)) { [System.IO.File]::WriteAllText($eventsFile, '[]', $utf8) }
}
