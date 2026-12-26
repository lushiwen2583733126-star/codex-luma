# Builds the tray host "CodexLuma.exe" with the .NET Framework compiler shipped with Windows.
# No elevation, no global packages. Re-run after editing host\*.cs.
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if(!(Test-Path -LiteralPath $csc)){throw '.NET Framework 4.x C# compiler not found'}
$node=(Get-Command node.exe -ErrorAction Stop).Source
$version=[version](& $node -p 'process.versions.node')
if($version -lt [version]'24.2.0'){throw "Node.js 24.2 or newer is required, found $version"}
[IO.File]::WriteAllText((Join-Path $root 'node.path'),$node)
$out=Join-Path $root 'CodexLuma.exe'
$refs='System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll','System.Web.Extensions.dll','System.Management.dll'
& $csc /nologo /target:winexe /optimize+ /codepage:65001 "/out:$out" "/win32icon:$(Join-Path $root 'Codex.ico')" ($refs|ForEach-Object{"/r:$_"}) (Join-Path $root 'host\Tray.cs') (Join-Path $root 'host\UsageWindow.cs')
if($LASTEXITCODE -ne 0){throw "csc failed with $LASTEXITCODE"}
Write-Output "Built $out (Node $version)"
