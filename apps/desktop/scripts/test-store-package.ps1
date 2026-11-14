# Windows-only, ephemeral hosted runner. Never use this certificate for submission.
param([Parameter(Mandatory=$true)][string]$Package)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Store installation drill requires an ephemeral GitHub runner' }
$Package = (Resolve-Path $Package).Path
# The package identity follows apps/desktop/package.json; a version bump needs no edit here.
$appVersion = (Get-Content -Raw (Join-Path $PSScriptRoot '..\package.json') | ConvertFrom-Json).version
if ($appVersion -notmatch '^\d+\.\d+\.\d+$') { throw "Unexpected package version: $appVersion" }
$identityVersion = "$appVersion.0"
$updateVersion = "$appVersion.1"
$root = Join-Path $env:RUNNER_TEMP 'izdar-store-qa'
New-Item -ItemType Directory -Force $root | Out-Null
function Run([string]$Exe, [string[]]$Arguments) {
    # Electron is a GUI-subsystem exe. PowerShell's & invocation can return
    # before it exits, leaving LASTEXITCODE stale. Always wait on its real handle.
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $Exe
    $info.UseShellExecute = $false
    foreach ($argument in $Arguments) { $info.ArgumentList.Add($argument) }
    $child = [Diagnostics.Process]::Start($info)
    try {
        if (-not $child.WaitForExit(180000)) { $child.Kill($true); throw "Timed out: $Exe" }
        if ($child.ExitCode -ne 0) { throw "Failed ($($child.ExitCode)): $Exe" }
    } finally { $child.Dispose() }
}
$kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$sdk = Get-ChildItem $kits -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'x64\makeappx.exe') } | Sort-Object Name -Descending | Select-Object -First 1
if (-not $sdk) { throw 'Windows SDK MakeAppx and SignTool required' }
$makeappx = Join-Path $sdk.FullName 'x64\makeappx.exe'
$signtool = Join-Path $sdk.FullName 'x64\signtool.exe'
$extract = Join-Path $root 'unsigned-contents'
Run $makeappx @('unpack','/p',$Package,'/d',$extract,'/o')
[xml]$manifest = Get-Content -Raw (Join-Path $extract 'AppxManifest.xml')
if ($manifest.Package.Identity.Name -cne 'TTLabs.IZDARIndustrial' -or
    $manifest.Package.Identity.Publisher -cne 'CN=4976180B-9C73-4187-A3A1-4AA2BE00F9C9' -or
    $manifest.Package.Identity.ProcessorArchitecture -cne 'x64' -or
    $manifest.Package.Identity.Version -cne $identityVersion -or
    $manifest.Package.Properties.PublisherDisplayName -cne 'T&T Labs' -or
    $manifest.Package.Properties.DisplayName -cne 'IZDAR Industrial') { throw 'Partner Center manifest identity mismatch' }
$appId = $manifest.Package.Applications.Application.Id
if ($appId -cne 'IZDARIndustrial') { throw 'Unexpected application ID' }
if (@($manifest.Package.Capabilities.ChildNodes | Where-Object { $_.Name -eq 'runFullTrust' }).Count -ne 1 -or
    @($manifest.Package.Capabilities.ChildNodes).Count -ne 1) { throw 'Unexpected capabilities: only runFullTrust is permitted' }
if (Test-Path (Join-Path $extract 'AppxSignature.p7x')) { throw 'Submission package must not contain a development signature' }
Run 'node' @('scripts/validate-store.cjs',$extract)
$submissionHash = (Get-FileHash $Package -Algorithm SHA256).Hash.ToLowerInvariant()
$submissionName = Split-Path $Package -Leaf
$provenance = @{ artifact=$submissionName; sha256=$submissionHash; source_sha=$env:GITHUB_SHA; run_id=$env:GITHUB_RUN_ID; format='appx'; architecture='x64'; identity='TTLabs.IZDARIndustrial'; publisher='CN=4976180B-9C73-4187-A3A1-4AA2BE00F9C9'; builder='26.17.0'; electron='44.10.2'; submission_signature='unsigned; Store signing required' }
$provenance | ConvertTo-Json | Set-Content (Join-Path (Split-Path $Package) 'store-provenance.json')
"$submissionHash  $submissionName" | Set-Content (Join-Path (Split-Path $Package) 'SHA256SUMS.txt')
# Preserve an existing NSIS profile if present; a fresh runner is expected. Use
# a sentinel only when no operator profile exists, and refuse unknown AppX data.
$nsis = Join-Path $env:APPDATA '@izdar\desktop'
if (Test-Path $nsis) { throw 'Refusing an existing NSIS profile on Store QA runner' }
New-Item -ItemType Directory -Force $nsis | Out-Null
$sentinel = Join-Path $nsis 'izdar-data.sqlite'
[IO.File]::WriteAllText($sentinel,'SYNTHETIC NSIS WITNESS - STORE MUST NOT OPEN OR MODIFY')
$witness = (Get-FileHash $sentinel).Hash
if (Get-AppxPackage -Name 'TTLabs.IZDARIndustrial') { throw 'Refusing existing Store installation' }
# No PFX is exported: the non-exportable key stays in the ephemeral user store.
$cert = New-SelfSignedCertificate -Type Custom -Subject 'CN=4976180B-9C73-4187-A3A1-4AA2BE00F9C9' -KeyUsage DigitalSignature -KeyExportPolicy NonExportable -CertStoreLocation 'Cert:\CurrentUser\My' -TextExtension @('2.5.29.19={text}','2.5.29.37={text}1.3.6.1.5.5.7.3.3')
$public = Join-Path $root 'TEST-ONLY.cer'
Export-Certificate -Cert $cert -FilePath $public | Out-Null
Import-Certificate -FilePath $public -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople' | Out-Null
$testPackage = Join-Path $root 'TEST-ONLY.appx'
Copy-Item $Package $testPackage
# Activate through the real AppsFolder identity, not an unpacked exe or test IPC.
Add-Type @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IApplicationActivationManager {
  [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, uint options, out uint processId);
  [PreserveSig] int ActivateForFile([MarshalAs(UnmanagedType.LPWStr)] string appId, IntPtr items, [MarshalAs(UnmanagedType.LPWStr)] string verb, out uint processId);
  [PreserveSig] int ActivateForProtocol([MarshalAs(UnmanagedType.LPWStr)] string appId, IntPtr items, out uint processId);
}
public static class StoreActivation {
  public static int Start(string id, string args) {
    object manager = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")));
    try { uint pid; int hr = ((IApplicationActivationManager)manager).ActivateApplication(id,args,0,out pid); Marshal.ThrowExceptionForHR(hr); return (int)pid; }
    finally { Marshal.ReleaseComObject(manager); }
  }
}
'@
function Launch([string]$Aumid, [bool]$Demo) {
    $arguments = '--enable-logging=stderr'
    if ($Demo) { $arguments += ' --demo' }
    $pidValue = [StoreActivation]::Start($Aumid,$arguments)
    $process = Get-Process -Id $pidValue
    $handle = $process.Handle
    $deadline = (Get-Date).AddSeconds(150)
    do {
        $process.Refresh()
        if ($process.HasExited) { throw 'Installed Store app exited before UI became ready' }
        if ($process.MainWindowTitle -eq 'IZDAR Industrial' -or ($Demo -and $process.MainWindowTitle -match '^IZDAR Industrial.+\(.+\)$')) { break }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $deadline)
    if (($Demo -and $process.MainWindowTitle -notmatch '^IZDAR Industrial.+\(.+\)$') -or (-not $Demo -and $process.MainWindowTitle -ne 'IZDAR Industrial')) { throw 'Installed Store main/preload/renderer did not load' }
    if (-not $process.CloseMainWindow()) { throw 'Installed Store window refused normal close' }
    if (-not $process.WaitForExit(30000) -or $process.ExitCode -ne 0) { throw 'Installed Store app did not exit normally' }
    Write-Output "Native Store identity launch/exit passed: demo=$Demo"
}
function Fixture([string]$Mode, [string]$ProfileDirectory, [string]$Resources) {
    $env:IZDAR_PACKAGED_RESOURCES = $Resources
    $env:ELECTRON_RUN_AS_NODE = '1'
    try {
        $electron = & node -p "require('electron')"
        Run $electron @('--require',(Join-Path $PSScriptRoot 'qa-electron.cjs'),(Join-Path $PSScriptRoot 'store-profile-fixture.cjs'),$Mode,$ProfileDirectory,(Join-Path $root 'receipt.json'))
    } finally { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue; Remove-Item Env:IZDAR_PACKAGED_RESOURCES -ErrorAction SilentlyContinue }
}
try {
    Run $signtool @('sign','/fd','SHA256','/sha1',$cert.Thumbprint,'/s','My',$testPackage)
    Run $signtool @('verify','/pa','/v',$testPackage)
    Add-AppxPackage -Path $testPackage
    $installed = Get-AppxPackage -Name 'TTLabs.IZDARIndustrial'
    if (-not $installed -or $installed.Publisher -cne 'CN=4976180B-9C73-4187-A3A1-4AA2BE00F9C9') { throw 'Installed identity missing or incorrect' }
    $family = $installed.PackageFamilyName
    $packageData = Join-Path $env:LOCALAPPDATA ('Packages\' + $family)
    $aumid = $family + '!' + $appId
    Launch $aumid $false
    Launch $aumid $true
    # Windows AppData virtualization differs by OS revision. Find the actual
    # unique namespace and record the observed path; never assume NSIS's path.
    $candidates = @((Join-Path $env:APPDATA 'TTLabs.IZDARIndustrial'))
    $candidates += @(Get-ChildItem $packageData -Directory -Recurse | Where-Object { $_.Name -ceq 'TTLabs.IZDARIndustrial' } | ForEach-Object FullName)
    $profiles = @($candidates | Sort-Object -Unique | Where-Object { Test-Path (Join-Path $_ 'IZDAR Industrial Demo\izdar-data.sqlite') })
    if ($profiles.Count -ne 1) { throw ('Cannot unambiguously locate Store data: ' + ($profiles -join ', ')) }
    $ProfileDirectory = Join-Path $profiles[0] 'IZDAR Industrial Demo'
    if (-not (Test-Path (Join-Path $profiles[0] 'profile\izdar-data.sqlite'))) { throw 'Normal Store profile did not initialize' }
    $resources = Join-Path $installed.InstallLocation 'app\resources'
    Fixture 'capture' $ProfileDirectory $resources
    Launch $aumid $true
    Fixture 'verify' $ProfileDirectory $resources
    # Private QA update only: same payload and identity, next revision. It is
    # NEVER an upload artifact or a product-version/release change.
    $updateContents = Join-Path $root 'update-contents'
    Copy-Item $extract $updateContents -Recurse
    $updateManifest = Join-Path $updateContents 'AppxManifest.xml'
    [xml]$updateXml = Get-Content -Raw $updateManifest
    $updateXml.Package.Identity.Version = $updateVersion
    $updateXml.Save($updateManifest)
    foreach ($name in @('AppxBlockMap.xml','[Content_Types].xml','AppxSignature.p7x')) { Remove-Item -LiteralPath (Join-Path $updateContents $name) -Force -ErrorAction SilentlyContinue }
    $update = Join-Path $root 'TEST-ONLY-UPDATE.appx'
    Run $makeappx @('pack','/d',$updateContents,'/p',$update,'/o')
    Run $signtool @('sign','/fd','SHA256','/sha1',$cert.Thumbprint,'/s','My',$update)
    Add-AppxPackage -Path $update
    $installed = Get-AppxPackage -Name 'TTLabs.IZDARIndustrial'
    if ($installed.Version.ToString() -ne $updateVersion -or $installed.PackageFamilyName -ne $family) { throw 'In-place Store identity update did not occur' }
    Launch $aumid $true
    Fixture 'verify' $ProfileDirectory (Join-Path $installed.InstallLocation 'app\resources')
    if ((Get-FileHash $sentinel).Hash -ne $witness) { throw 'Store touched the original NSIS database' }
    Remove-AppxPackage -Package $installed.PackageFullName
    if (Get-AppxPackage -Name 'TTLabs.IZDARIndustrial') { throw 'Store uninstall did not complete' }
    $retained = Test-Path (Join-Path $ProfileDirectory 'izdar-data.sqlite')
    Write-Output "Observed Store uninstall data retention on $env:RUNNER_OS : $retained; data path=$ProfileDirectory"
    # Regardless of uninstall cleanup, recovery must work from an external backup.
    $restore = Join-Path $root 'post-uninstall-restore'; New-Item -ItemType Directory $restore | Out-Null
    Copy-Item (Join-Path $root 'store-external-backup.sqlite') (Join-Path $restore 'izdar-data.sqlite')
    Fixture 'verify' $restore (Join-Path $extract 'app\resources')
    if ((Get-FileHash $Package -Algorithm SHA256).Hash.ToLowerInvariant() -ne $submissionHash) { throw 'Unsigned submission artifact was modified' }
    $provenance['installed_startup'] = 'passed (normal and demo, native AUMID)'
    $provenance['restart_update_recovery'] = "passed ($identityVersion -> test-only $updateVersion)"
    $provenance['uninstall_retained_profile_on_runner'] = $retained
    $provenance | ConvertTo-Json | Set-Content (Join-Path (Split-Path $Package) 'store-provenance.json')
    $summary = @('### Microsoft Store AppX validation',"Artifact: ``$submissionName``", "SHA-256: ``$submissionHash``",'Identity/manifest/ASAR/fuses: PASS','Native installed startup, restart, in-place identity update, SQLite WAL/SHM and external recovery: PASS','NSIS database witness: unchanged',"Observed uninstall profile retention: $retained (never rely on this; external backup required)",'Submission package is unsigned; test certificates/packages are excluded from uploads.')
    $summary | Add-Content $env:GITHUB_STEP_SUMMARY
    $summary | Write-Output
} finally {
    Get-AppxPackage -Name 'TTLabs.IZDARIndustrial' | Remove-AppxPackage -ErrorAction Continue
    Remove-Item ('Cert:\LocalMachine\TrustedPeople\' + $cert.Thumbprint) -ErrorAction SilentlyContinue
    Remove-Item ('Cert:\CurrentUser\My\' + $cert.Thumbprint) -ErrorAction SilentlyContinue
    if ((Test-Path $sentinel) -and (Get-FileHash $sentinel).Hash -eq $witness) { Remove-Item $nsis -Recurse -Force }
}
