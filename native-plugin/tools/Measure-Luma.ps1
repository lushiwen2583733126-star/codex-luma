<#
.SYNOPSIS
  Samples CPU and memory of the Codex desktop app, its CLI helpers, the Luma tray edition and the Luma plugin server.

.DESCRIPTION
  Groups:
    codex-app    ChatGPT.exe from the OpenAI.Codex_* package (all Electron processes).
    codex-cli    codex.exe, codex-code-mode-host.exe, codex-windows-sandbox*.exe, node_repl.exe and codex-computer-use*.exe
                 from the OpenAI.Codex_* package, plus node.exe under OpenAI.CodexPrimaryRuntime*.
    luma-tray    CodexLuma.exe and node.exe running stats\worker.mjs.
    luma-plugin  node.exe running server/index.mjs whose parent is cmd.exe running launch.cmd, plus that cmd.exe.

  Every sample reads Get-Process (CPU time, working set, private bytes). Win32_Process is queried once per new pid for the
  path, command line and parent. CPU is the per-sample delta of TotalProcessorTime per group divided by the measured wall
  time and the logical processor count, so 100 means the whole machine. "core %" is that value times the core count
  (100 = one full core). CPU spent in the interval in which a process exits is not counted. Processes this shell may not
  open (for example the sandbox service running as SYSTEM) count toward memory only and are listed under "no CPU access".

.EXAMPLE
  .\Measure-Luma.ps1 -Seconds 60 -Interval 1 -Label idle -OutJson .\idle.json
#>
param([int]$Seconds=60,[double]$Interval=1,[string]$Label='',[string]$OutJson)

$ErrorActionPreference = 'Stop'
if ($Seconds -lt 1) { throw '-Seconds must be at least 1.' }
if ($Interval -lt 0.1) { throw '-Interval must be at least 0.1.' }

$groups = 'codex-app', 'codex-cli', 'luma-tray', 'luma-plugin'
$cores = [Environment]::ProcessorCount
$candidateRx = '^(?:ChatGPT|codex|codex-code-mode-host|codex-windows-sandbox.*|node_repl|codex-computer-use.*|node|CodexLuma|cmd)$'
$packageRx = '\\WindowsApps\\OpenAI\.Codex_[^\\]+\\'
$runtimeRx = '\\OpenAI\.CodexPrimaryRuntime[^\\]*\\'
$serverRx = 'server[\\/]index\.mjs'
$workerRx = 'stats[\\/]worker\.mjs'

# pid -> cached identity (name, start time, CIM path/command line/parent, group). Only live candidates stay cached.
$info = @{}

function Resolve-New([System.Collections.Generic.List[int]]$ids) {
  for ($i = 0; $i -lt $ids.Count; $i += 40) {
    $chunk = $ids.GetRange($i, [Math]::Min(40, $ids.Count - $i))
    $filter = ($chunk | ForEach-Object { 'ProcessId=' + $_ }) -join ' OR '
    $rows = @()
    try { $rows = @(Get-CimInstance -ClassName Win32_Process -Filter $filter -Property ProcessId, ParentProcessId, ExecutablePath, CommandLine) } catch { }
    foreach ($r in $rows) {
      $e = $info[[int]$r.ProcessId]
      if (-not $e) { continue }
      $e.Path = [string]$r.ExecutablePath
      $e.Cmd = [string]$r.CommandLine
      $e.Parent = [int]$r.ParentProcessId
      $e.Resolved = $true
      # Services running as SYSTEM hide their path from a normal shell; the service entry still has it.
      if (-not $e.Path -and $e.Name -like 'codex*') {
        try {
          $svc = @(Get-CimInstance -ClassName Win32_Service -Filter ('ProcessId=' + $r.ProcessId) -Property PathName)
          if ($svc.Count -and $svc[0].PathName) { $e.Path = $svc[0].PathName -replace '^\s*"([^"]+)".*$', '$1' }
        } catch { }
      }
    }
  }
}

function Get-Group($e) {
  $n = $e.Name; $path = [string]$e.Path; $cmd = [string]$e.Cmd
  if ($n -eq 'CodexLuma') { return 'luma-tray' }
  if ($n -eq 'node') {
    if ($cmd -match $workerRx) { return 'luma-tray' }
    if ($cmd -match $serverRx) {
      $parent = $info[$e.Parent]
      if ($parent -and $parent.Name -eq 'cmd' -and $parent.Cmd -match 'launch\.cmd') { $parent.Group = 'luma-plugin'; return 'luma-plugin' }
    }
    if ($path -match $runtimeRx) { return 'codex-cli' }
    return $null
  }
  if ($n -eq 'cmd') {
    if ($e.Group) { return $e.Group }
    if ($cmd -match 'launch\.cmd' -and $cmd -match $serverRx) { return 'luma-plugin' }
    return $null
  }
  if ($path -notmatch $packageRx) { return $null }
  if ($n -eq 'ChatGPT') { return 'codex-app' }
  return 'codex-cli'
}

function Get-Stats([System.Collections.Generic.List[double]]$v) {
  if ($v.Count -eq 0) { return @{ avg = 0.0; p95 = 0.0; max = 0.0 } }
  $a = $v.ToArray(); [Array]::Sort($a)
  $sum = 0.0; foreach ($x in $a) { $sum += $x }
  $i = [Math]::Max(0, [int][Math]::Ceiling(0.95 * $a.Length) - 1)
  @{ avg = $sum / $a.Length; p95 = $a[$i]; max = $a[$a.Length - 1] }
}

$series = @{}
foreach ($g in $groups) {
  $series[$g] = [pscustomobject]@{
    Procs = [System.Collections.Generic.List[int]]::new()
    Cpu   = [System.Collections.Generic.List[double]]::new()
    Ws    = [System.Collections.Generic.List[double]]::new()
    Priv  = [System.Collections.Generic.List[double]]::new()
    Pids  = [System.Collections.Generic.HashSet[int]]::new()
    NoCpu = [System.Collections.Generic.HashSet[int]]::new()
  }
}

$self = [Diagnostics.Process]::GetCurrentProcess()
$selfCpu0 = $self.TotalProcessorTime
$startedAt = Get-Date
$sw = [Diagnostics.Stopwatch]::StartNew()
$steps = [int][Math]::Floor($Seconds / $Interval)
$prevTicks = @{}; $prevAt = [TimeSpan]::Zero; $prevWall = $startedAt

for ($k = 0; $k -le $steps; $k++) {
  $wait = [int]($k * $Interval * 1000 - $sw.Elapsed.TotalMilliseconds)
  if ($wait -gt 0) { Start-Sleep -Milliseconds $wait }

  $procs = Get-Process
  $alive = @{}
  $new = [System.Collections.Generic.List[int]]::new()
  foreach ($p in $procs) {
    if ($p.ProcessName -notmatch $candidateRx) { continue }
    $id = $p.Id
    $alive[$id] = $p
    $e = $info[$id]
    if (-not $e -or $e.Name -ne $p.ProcessName) {
      $st = $null
      try { $st = $p.StartTime } catch { }
      $info[$id] = [pscustomobject]@{ Name = $p.ProcessName; Path = ''; Cmd = ''; Parent = 0; Start = $st; Group = $null; Resolved = $false; Tries = 0 }
      $new.Add($id)
    } elseif (-not $e.Resolved -and $e.Tries -lt 3) {
      $new.Add($id)
    }
  }
  foreach ($id in @($info.Keys)) { if (-not $alive.ContainsKey($id)) { $info.Remove($id) } }
  if ($new.Count) {
    Resolve-New $new
    foreach ($id in $new) {
      $e = $info[$id]; $e.Tries++
      if ($e.Resolved) { $e.Group = Get-Group $e }
    }
  }

  $at = $sw.Elapsed; $wall = Get-Date
  $dt = ($at - $prevAt).Ticks
  $cnt = @{}; $tk = @{}; $ws = @{}; $pv = @{}
  foreach ($g in $groups) { $cnt[$g] = 0; $tk[$g] = [long]0; $ws[$g] = [long]0; $pv[$g] = [long]0 }
  $nowTicks = @{}
  foreach ($id in $alive.Keys) {
    $e = $info[$id]
    if (-not $e -or -not $e.Group) { continue }
    $g = $e.Group; $p = $alive[$id]; $s = $series[$g]
    $cnt[$g]++; $ws[$g] += $p.WorkingSet64; $pv[$g] += $p.PrivateMemorySize64
    [void]$s.Pids.Add($id)
    $t = $null
    try { $t = $p.TotalProcessorTime } catch { }
    if ($null -eq $t) { [void]$s.NoCpu.Add($id); continue }
    $now = $t.Ticks; $nowTicks[$id] = $now
    if ($k -eq 0) { continue }
    if ($prevTicks.ContainsKey($id) -and $now -ge $prevTicks[$id]) { $tk[$g] += $now - $prevTicks[$id] }
    elseif ($e.Start -and $e.Start -gt $prevWall) { $tk[$g] += $now }  # started during this interval
  }
  foreach ($g in $groups) {
    $s = $series[$g]
    $s.Procs.Add($cnt[$g]); $s.Ws.Add($ws[$g] / 1MB); $s.Priv.Add($pv[$g] / 1MB)
    if ($k -gt 0 -and $dt -gt 0) { $s.Cpu.Add($tk[$g] / ($dt * $cores) * 100) }
  }
  $prevTicks = $nowTicks; $prevAt = $at; $prevWall = $wall
  foreach ($p in $procs) { $p.Dispose() }
}

$elapsed = $sw.Elapsed.TotalSeconds
$self.Refresh()
$selfMs = ($self.TotalProcessorTime - $selfCpu0).TotalMilliseconds

$out = [ordered]@{
  label = $Label; start = $startedAt.ToString('o'); seconds = $Seconds; interval = $Interval; cores = $cores
  samples = $steps; elapsed = [Math]::Round($elapsed, 2); selfCpuMs = [Math]::Round($selfMs); groups = [ordered]@{}
}
$fmt = '{0,-11} {1,6} {2,5} {3,8:F3} {4,8:F3} {5,8:F3} {6,7:F1} {7,7:F1} {8,7:F1} {9,9:F1} {10,9:F1} {11,9:F1} {12,9:F1}'
$lines = @()
$notes = @()
foreach ($g in $groups) {
  $s = $series[$g]
  $c = Get-Stats $s.Cpu; $w = Get-Stats $s.Ws; $m = Get-Stats $s.Priv
  $pmin = 0; $pmax = 0
  if ($s.Procs.Count) { $mo = $s.Procs | Measure-Object -Minimum -Maximum; $pmin = [int]$mo.Minimum; $pmax = [int]$mo.Maximum }
  $out.groups[$g] = [ordered]@{
    procsMin = $pmin; procsMax = $pmax; pids = $s.Pids.Count; cpuNoAccess = $s.NoCpu.Count
    cpu = [ordered]@{ avg = [Math]::Round($c.avg, 3); p95 = [Math]::Round($c.p95, 3); max = [Math]::Round($c.max, 3) }
    cpuCore = [ordered]@{ avg = [Math]::Round($c.avg * $cores, 2); p95 = [Math]::Round($c.p95 * $cores, 2); max = [Math]::Round($c.max * $cores, 2) }
    workingSetMB = [ordered]@{ avg = [Math]::Round($w.avg, 1); max = [Math]::Round($w.max, 1) }
    privateMB = [ordered]@{ avg = [Math]::Round($m.avg, 1); max = [Math]::Round($m.max, 1) }
  }
  $procText = if ($pmin -eq $pmax) { "$pmax" } else { "$pmin-$pmax" }
  $lines += $fmt -f $g, $procText, $s.Pids.Count, $c.avg, $c.p95, $c.max, ($c.avg * $cores), ($c.p95 * $cores), ($c.max * $cores), $w.avg, $w.max, $m.avg, $m.max
  if ($s.NoCpu.Count) { $notes += "$g has $($s.NoCpu.Count) process(es) without CPU access (memory only; run elevated to include them)." }
}

$title = 'Measure-Luma' + $(if ($Label) { " [$Label]" } else { '' })
'{0}  start {1:yyyy-MM-dd HH:mm:ss}  {2:N1} s, {3} samples every {4} s, {5} logical cores' -f $title, $startedAt, $elapsed, $steps, $Interval, $cores
'{0,-11} {1,6} {2,5} {3,-26} {4,-23} {5,-19} {6,-19}' -f '', '', '', '  CPU % of machine', '  CPU % of one core', '  working set MB', '  private MB'
'{0,-11} {1,6} {2,5} {3,8} {4,8} {5,8} {6,7} {7,7} {8,7} {9,9} {10,9} {11,9} {12,9}' -f 'group', 'procs', 'pids', 'avg', 'p95', 'max', 'avg', 'p95', 'max', 'avg', 'max', 'avg', 'max'
$lines
$notes
'Measure-Luma itself: {0:N0} ms CPU ({1:N2}% of one core)' -f $selfMs, ($selfMs / 10 / [Math]::Max($elapsed, 0.001))

if ($OutJson) {
  $path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutJson)
  $dir = Split-Path -Parent $path
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  [IO.File]::WriteAllText($path, ($out | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding $false))
  "JSON written to $path"
}
