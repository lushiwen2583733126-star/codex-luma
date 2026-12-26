# Kept for old shortcuts. The tray host opens Codex with the local debug port, applies the
# wallpaper and the composer statistics, and asks before restarting a normally started Codex.
$exe=Join-Path $PSScriptRoot 'CodexLuma.exe'
if(!(Test-Path -LiteralPath $exe)){& (Join-Path $PSScriptRoot 'build.ps1')}
Start-Process -FilePath $exe -ArgumentList '--open' -WorkingDirectory $PSScriptRoot
