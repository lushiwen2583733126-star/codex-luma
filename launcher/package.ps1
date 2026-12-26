param([ValidateSet('cli','path','open','show')][string]$Action='path')
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$package=Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1
if (!$package -or $package.PackageFamilyName -ne 'OpenAI.Codex_2p2nqsd0c76g0') {throw 'Codex Store package unavailable'}
$base=Join-Path $package.InstallLocation 'app'
if ($Action -eq 'cli') {
    $exe=Join-Path $base 'resources\codex.exe'
    if (!(Test-Path -LiteralPath $exe -PathType Leaf)) {throw 'Missing Codex CLI'}
    $exe
    return
}
if ($Action -eq 'path') {Join-Path $base 'ChatGPT.exe';return}
[xml]$manifest=Get-Content -LiteralPath (Join-Path $package.InstallLocation 'AppxManifest.xml') -Raw
$entry=$manifest.Package.Applications.Application|Where-Object {$_.Executable -like '*ChatGPT.exe'}|Select-Object -First 1
if (!$entry.Id) {throw 'No desktop launch entry'}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IComposerActivation {
    [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id, [MarshalAs(UnmanagedType.LPWStr)] string args, uint options, out uint pid);
}
public static class ComposerActivation {
    public static uint Open(string id,string args) {
        var manager=(IComposerActivation)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")));
        try {
            uint pid;
            Marshal.ThrowExceptionForHR(manager.ActivateApplication(id,args,2,out pid));
            return pid;
        } finally { Marshal.ReleaseComObject(manager); }
    }
}
'@
$flags=if($Action -eq 'open'){'--remote-debugging-port=0 --remote-debugging-address=127.0.0.1'}else{''}
[ComposerActivation]::Open(($package.PackageFamilyName+'!'+$entry.Id),$flags)
