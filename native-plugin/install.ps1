<#
  登记「Codex Luma」Codex 本地插件。插件在 codex-luma 目录就地维护，不复制。
  - 校验 codex-luma\.codex-plugin\plugin.json 的 name
  - 在个人插件市场 %USERPROFILE%\.agents\plugins\marketplace.json 登记或更新 codex-luma
    （保留其他条目和市场名，先写临时文件再替换，UTF-8 无 BOM，不留备份）
  - 显式指定 -LumaDir 并找到 default.png 或 dragon.png 时，在 codex-luma\assets 生成缺失或过期的横幅和头像
  - 加 -Add 时调用 codex.exe plugin add，把插件装进 Codex 自己的缓存
  不修改 config.toml，不重启 Codex，不需要管理员权限。
  -LumaDir 只在没有运行中的 CodexLuma.exe（或它的目录里没有 dragon.png）时使用。
#>
[CmdletBinding()]
param(
  [string]$LumaDir,
  [switch]$NoArt,
  [switch]$Add,
  # 仅供测试：替代 $PSScriptRoot\codex-luma。
  [Parameter(DontShow)][string]$PluginRoot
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

# 1. 插件目录与清单
if (-not $PluginRoot) { $PluginRoot = Join-Path $PSScriptRoot $pluginName }
$root = [IO.Path]::GetFullPath($PluginRoot).TrimEnd('\')
$manifestPath = Join-Path $root '.codex-plugin\plugin.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw "找不到插件清单：$manifestPath" }
$manifest = [IO.File]::ReadAllText($manifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
if ($manifest.name -ne $pluginName) { throw "插件清单的 name 是「$($manifest.name)」，不是 $pluginName，已停止。" }

# 2. source.path：相对于个人插件市场的根目录 %USERPROFILE%，必须以 ./ 开头且不出界
if (-not $env:USERPROFILE -or -not [IO.Path]::IsPathRooted($env:USERPROFILE)) { throw 'USERPROFILE 无效，已停止。' }
$userDir = [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\')
if (-not $root.StartsWith($userDir + '\', [StringComparison]::OrdinalIgnoreCase)) {
  throw "插件目录 $root 不在用户目录 $userDir 里，个人插件市场无法引用它。"
}
$relPath = './' + $root.Substring($userDir.Length + 1).Replace('\', '/')

# 3. 自定义横幅与头像（私有图片，只在缺失或比 dragon.png 旧时生成）
$assets = Join-Path $root 'assets'
if ($NoArt -or -not $LumaDir) { $artNote = '使用中性默认图案（自定义图片须指定 -LumaDir）' }
else {
  $dirs = @()
  if ($LumaDir) { $dirs += $LumaDir }
  $dragon = $dirs | Where-Object { $_ } | ForEach-Object { Join-Path $_ 'default.png'; Join-Path $_ 'dragon.png' } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
  if (-not $dragon) { $artNote = '跳过（指定目录中未找到 default.png 或 dragon.png）' }
  else {
    $src = Get-Item -LiteralPath $dragon
    $stale = @('hero.jpg', 'avatar.png' | ForEach-Object { Join-Path $assets $_ } | Where-Object {
      -not (Test-Path -LiteralPath $_ -PathType Leaf) -or (Get-Item -LiteralPath $_).LastWriteTimeUtc -lt $src.LastWriteTimeUtc })
    if ($stale.Count -eq 0) { $artNote = '已是最新' }
    else {
      try {
        & (Join-Path $PSScriptRoot 'tools\New-LumaArt.ps1') -Source $src.FullName -Destination $assets | Out-Null
        $artNote = "已生成（来源 $($src.FullName)）"
      } catch { $artNote = "生成失败：$($_.Exception.Message)" }
    }
  }
}

# 4. 个人插件市场
$mpDir = Join-Path $userDir '.agents\plugins'
$mpFile = Join-Path $mpDir 'marketplace.json'
$entry = [pscustomobject][ordered]@{
  name     = $pluginName
  source   = [pscustomobject][ordered]@{ source = 'local'; path = $relPath }
  policy   = [pscustomobject][ordered]@{ installation = 'AVAILABLE'; authentication = 'ON_INSTALL' }
  category = 'Productivity'
}
$list = New-Object System.Collections.Generic.List[object]
if (Test-Path -LiteralPath $mpFile -PathType Leaf) {
  try { $mp = [IO.File]::ReadAllText($mpFile, [Text.Encoding]::UTF8) | ConvertFrom-Json }
  catch { throw "无法解析 $mpFile，未修改：$($_.Exception.Message)" }
  if ($mp -isnot [System.Management.Automation.PSCustomObject]) { throw "$mpFile 不是 JSON 对象，未修改。" }
  $placed = $false
  foreach ($p in @($mp.plugins)) {
    if ($null -eq $p) { continue }
    if ($p.name -eq $pluginName) { if (-not $placed) { $list.Add($entry); $placed = $true } }
    else { $list.Add($p) }
  }
  if (-not $placed) { $list.Add($entry) }
  if (-not $mp.name) {
    if ($mp.PSObject.Properties['name']) { $mp.name = 'luma-local' }
    else { $mp | Add-Member -NotePropertyName name -NotePropertyValue 'luma-local' }
  }
} else {
  New-Item -ItemType Directory -Force -Path $mpDir | Out-Null
  $mp = [pscustomobject][ordered]@{
    name      = 'luma-local'
    interface = [pscustomobject][ordered]@{ displayName = 'Luma 本地插件' }
  }
  $list.Add($entry)
}
$plugins = [object[]]$list.ToArray()
if ($mp.PSObject.Properties['plugins']) { $mp.plugins = $plugins }
else { $mp | Add-Member -NotePropertyName plugins -NotePropertyValue $plugins }
Write-TextAtomic $mpFile ($mp | ConvertTo-Json -Depth 20)

$saved = [IO.File]::ReadAllText($mpFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
$mpName = [string]$saved.name
$mpLabel = if ($saved.interface -and $saved.interface.displayName) { [string]$saved.interface.displayName } else { $mpName }
$key = "$pluginName@$mpName"
$cli = Get-CodexCli

Write-Host ("已登记 Codex Luma {0}" -f $manifest.version)
Write-Host ("  插件目录：{0}" -f $root)
Write-Host ("  插件市场：{0}（{1}，path {2}）" -f $mpFile, $mpName, $relPath)
Write-Host ("  配置键名：{0}" -f $key)
Write-Host ("  横幅头像：{0}" -f $artNote)
if ($cli) { Write-Host ("  Codex 版本：{0}" -f $cli.Version) } else { Write-Host '  Codex：没有找到 Store 版 OpenAI.Codex' }

# 5. 安装到 Codex
if ($Add) {
  if (-not $cli -or -not $cli.Exe) { Write-Warning '找不到 codex.exe，未安装。请在 Codex「插件」页面安装。'; exit 1 }
  if ($mpName -notmatch '^[A-Za-z0-9._-]+$') { Write-Warning "插件市场名「$mpName」含有不支持的字符，未调用 codex.exe。"; exit 1 }
  $r = Invoke-CodexCli $cli.Exe @('plugin', 'add', $key)
  if ($r.Output) { $r.Output -split "`r?`n" | ForEach-Object { Write-Host "  | $_" } }
  if ($r.ExitCode -ne 0) { Write-Warning ("codex plugin add 失败（退出码 {0}）。" -f $r.ExitCode); exit $r.ExitCode }
  Write-Host ("已安装 {0}。完全退出 Codex（包括托盘里的 Codex）后重新打开生效。" -f $key)
} else {
  Write-Host '安装或更新（任选其一），之后完全退出并重新打开 Codex：'
  Write-Host ("  1. Codex「插件」页面，来源选「{0}」，安装「Codex Luma」" -f $mpLabel)
  if ($cli -and $cli.Exe) { Write-Host ("  2. & '{0}' plugin add {1}" -f $cli.Exe, $key) }
  else { Write-Host ("  2. codex plugin add {0}" -f $key) }
  Write-Host '  （或者重新运行本脚本并加 -Add）'
}
