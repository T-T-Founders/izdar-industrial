# Real installed entry point, default synthetic profile; no debugger/test IPC.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Hosted installation QA context required' }
if (-not $env:IZDAR_INSTALL_QA_EXECUTABLE) { throw 'Installed QA executable required' }
$stdout = Join-Path $env:IZDAR_INSTALL_QA_DIR 'installed-ui-stdout.log'
$stderr = Join-Path $env:IZDAR_INSTALL_QA_DIR 'installed-ui-stderr.log'
$app = Start-Process -FilePath $env:IZDAR_INSTALL_QA_EXECUTABLE -ArgumentList '--enable-logging=stderr' -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
# Keep the native process handle before exit. Windows PowerShell's detached
# Start-Process object can otherwise lose ExitCode after WaitForExit returns.
$installedProcessHandle = $app.Handle
try {
    $deadline = (Get-Date).AddSeconds(45)
    do {
        $app.Refresh()
        if ($app.HasExited) { throw 'Installed application exited before showing its window' }
        if ($app.MainWindowTitle -eq 'IZDAR Industrial') { break }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $deadline)
    if ($app.MainWindowTitle -ne 'IZDAR Industrial') { throw ('Installed main window did not become ready; observed: ' + $app.MainWindowTitle) }
    if (-not $app.CloseMainWindow()) { throw 'Installed main window refused close request' }
    if (-not $app.WaitForExit(30000)) { throw 'Installed application did not close normally' }
    if ($null -eq $app.ExitCode) { throw 'Installed application exit code is unavailable' }
    if ($app.ExitCode -ne 0) { throw ('Installed application returned exit code ' + $app.ExitCode) }
    Write-Output ('Installed application native exit code: ' + $app.ExitCode)
    Write-Output 'Real installed main/preload/renderer opened its default synthetic profile and closed normally.'
} finally {
    $app.Refresh()
    if (-not $app.HasExited) { $app.Kill(); $app.WaitForExit() }
    if (Test-Path $stdout) { Get-Content $stdout }
    if (Test-Path $stderr) { Get-Content $stderr }
}
