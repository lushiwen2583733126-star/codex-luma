<#
  取消登记「Codex Luma」Codex 本地插件。
  - -Remove：先运行 codex.exe plugin remove codex-luma@<市场名>，卸载插件并清理 Codex 缓存
  - 从 %USERPROFILE%\.agents\plugins\marketplace.json 移除 codex-luma；
    没有其他条目且市场名是 luma-local 时删除该文件。不留备份。
  - -RemoveData：删除 %LOCALAPPDATA%\LumaSkin\plugin（插件的设置和日志）
  不删除插件源码目录 codex-luma，不删除托盘版共享的 LumaSkin\stats\analytics.sqlite。
#>
[CmdletBinding()]
param(
  [switch]$RemoveData,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$pluginName = 'codex-luma'

function Get-CodexCli {
  $pkg = $null
  try { $pkg = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1 } catch { }
  if (-not $pkg) { return $null }
  $exe = Join-Path $pkg.InstallLocation 'app\resources\codex.exe'
  [pscustomobject]@{ Version = [string]$pkg.Version; Exe = $(if (Test-Path -LiteralPath $exe -PathType Leaf) { $exe } else { $null }) }
}

function Invoke-CodexCli([string]$Exe, [string[]]$Arguments) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Exe
  $psi.Arguments = ($Arguments | ForEach-Object { '"' + $_ + '"' }) -join ' '
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
  $p = [Diagnostics.Process]::Start($psi)
  $p.StandardInput.Close()
  $out = $p.StandardOutput.ReadToEndAsync()
  $err = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit(180000)) {
    try { $p.Kill() } catch { }
    throw 'codex.exe 3 分钟内没有结束，已终止。'
  }
  $p.WaitForExit()
  [pscustomobject]@{ ExitCode = $p.ExitCode; Output = (@($out.Result, $err.Result) -join "`n").Trim() }
}

function Write-TextAtomic([string]$Path, [string]$Text) {
  $tmp = Join-Path (Split-Path -Parent $Path) ('.' + [IO.Path]::GetFileName($Path) + '.' + [guid]::NewGuid().ToString('N') + '.tmp')
  try {
    [IO.File]::WriteAllText($tmp, $Text, (New-Object Text.UTF8Encoding $false))
    if ([IO.File]::Exists($Path)) { [IO.File]::Replace($tmp, $Path, [NullString]::Value) }
    else { [IO.File]::Move($tmp, $Path) }
  } finally {
    if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
  }
}

if (-not $env:USERPROFILE -or -not [IO.Path]::IsPathRooted($env:USERPROFILE)) { throw 'USERPROFILE 无效，已停止。' }
$userDir = [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\')
$mpFile = Join-Path $userDir '.agents\plugins\marketplace.json'
$mp = $null
if (Test-Path -LiteralPath $mpFile -PathType Leaf) {
  try { $mp = [IO.File]::ReadAllText($mpFile, [Text.Encoding]::UTF8) | ConvertFrom-Json }
  catch { throw "无法解析 $mpFile，未修改：$($_.Exception.Message)" }
  if ($mp -isnot [System.Management.Automation.PSCustomObject]) { throw "$mpFile 不是 JSON 对象，未修改。" }
}
$mpName = if ($mp -and $mp.name) { [string]$mp.name } else { 'luma-local' }
$key = "$pluginName@$mpName"

# 1. 从 Codex 卸载（清理 Codex 缓存和 config.toml 里的开关由 Codex 自己完成）
if ($Remove) {
  $cli = Get-CodexCli
  if (-not $cli -or -not $cli.Exe) { Write-Warning '找不到 codex.exe，未改动任何文件。可去掉 -Remove，并在 Codex「插件」页面卸载。'; exit 1 }
  if ($mpName -notmatch '^[A-Za-z0-9._-]+$') { Write-Warning "插件市场名「$mpName」含有不支持的字符，未调用 codex.exe。"; exit 1 }
  $r = Invoke-CodexCli $cli.Exe @('plugin', 'remove', $key)
  if ($r.Output) { $r.Output -split "`r?`n" | ForEach-Object { Write-Host "  | $_" } }
  if ($r.ExitCode -ne 0) {
    Write-Warning ("codex plugin remove 失败（退出码 {0}），未改动插件市场。插件本来就没装时，去掉 -Remove 重新运行。" -f $r.ExitCode)
    exit $r.ExitCode
  }
  Write-Host "已从 Codex 卸载 $key"
}

# 2. 个人插件市场
if (-not $mp) { Write-Host "没有插件市场文件：$mpFile" }
else {
  $all = @($mp.plugins | Where-Object { $null -ne $_ })
  $rest = @($all | Where-Object { $_.name -ne $pluginName })
  if ($rest.Count -eq $all.Count) { Write-Host "插件市场里没有 ${pluginName}：$mpFile" }
  elseif ($rest.Count -eq 0 -and $mp.name -eq 'luma-local') {
    Remove-Item -LiteralPath $mpFile -Force
    Write-Host "已删除只含本插件的插件市场 $mpFile"
  } else {
    $mp.plugins = [object[]]$rest
    Write-TextAtomic $mpFile ($mp | ConvertTo-Json -Depth 20)
    Write-Host "已从 $mpFile 移除 $pluginName（保留 $($rest.Count) 个其他条目）"
  }
}

# 3. 插件自己的数据（共享统计库在 LumaSkin\stats，不在这里）
if ($RemoveData) {
  if (-not $env:LOCALAPPDATA -or -not [IO.Path]::IsPathRooted($env:LOCALAPPDATA)) { throw 'LOCALAPPDATA 无效，未删除插件数据。' }
  $data = Join-Path ([IO.Path]::GetFullPath($env:LOCALAPPDATA)) 'LumaSkin\plugin'
  if (-not (Test-Path -LiteralPath $data)) { Write-Host "没有插件数据目录：$data" }
  else {
    $links = @(@(Get-Item -LiteralPath $data -Force) + @(Get-ChildItem -LiteralPath $data -Recurse -Force) |
      Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })
    if ($links.Count -gt 0) { Write-Warning "$data 里有链接（$($links[0].FullName)），为保护共享数据未删除，请手动处理。"; exit 1 }
    try { Remove-Item -LiteralPath $data -Recurse -Force }
    catch { Write-Warning "删除 $data 失败：$($_.Exception.Message) 请完全退出 Codex 后重试。"; exit 1 }
    Write-Host "已删除插件数据 $data"
  }
}

Write-Host ("保留：插件源码 {0}；托盘版共享统计库 LumaSkin\stats\analytics.sqlite" -f (Join-Path $PSScriptRoot $pluginName))
if (-not $Remove) { Write-Host '如果 Codex 里还装着「Codex Luma」，请在「插件」页面卸载（或下次加 -Remove 运行），然后完全退出并重新打开 Codex。' }
else { Write-Host '完全退出并重新打开 Codex 后，插件入口消失。' }
