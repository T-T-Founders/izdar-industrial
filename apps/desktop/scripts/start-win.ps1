# Starts the desktop program (apps/desktop) on Windows with Electron run from %LOCALAPPDATA%.
#
# Why: when the project folder carries an AI-agent sandbox's access rules (e.g. Codex adds "Everyone: deny delete" and sandbox SIDs
# to the workspace), Chromium's own sandbox cannot start from node_modules\electron\dist and electron.exe exits at once with
# 0x80000003 (-2147483645) and no message. The same, unchanged binary works from a folder without those rules. This script copies
# node_modules\electron\dist there once per Electron version and, on every start, checks that every file of the copy has the same
# SHA-256 as in node_modules (a partial or altered copy is replaced). Nothing is disabled: Chromium's sandbox stays on, the profile and
# database are the normal ones.
#
#   powershell -ExecutionPolicy Bypass -File apps\desktop\scripts\start-win.ps1
$ErrorActionPreference = "Stop"
$app = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $app "node_modules\electron\dist"
$version = (Get-Content (Join-Path $dist "version") -Raw).Trim()
$target = Join-Path $env:LOCALAPPDATA ("izdar-electron\" + $version)

# Relative path -> SHA-256 of every file under a folder.
function Get-Manifest([string]$root) {
  $map = @{}
  if (-not (Test-Path $root)) { return $map }
  foreach ($file in Get-ChildItem $root -Recurse -File) { $map[$file.FullName.Substring($root.Length).TrimStart('\')] = (Get-FileHash $file.FullName -Algorithm SHA256).Hash }
  return $map
}
function Test-Same($a, $b) {
  if ($a.Count -ne $b.Count) { return $false }
  foreach ($key in $a.Keys) { if (-not $b.ContainsKey($key) -or $b[$key] -ne $a[$key]) { return $false } }
  return $true
}

$source = Get-Manifest $dist
if (-not (Test-Same $source (Get-Manifest $target))) {
  Write-Host "Copying Electron $version to $target ..."
  if (Test-Path $target) { Remove-Item $target -Recurse -Force }
  New-Item -ItemType Directory -Force $target | Out-Null
  Copy-Item (Join-Path $dist "*") $target -Recurse -Force
  if (-not (Test-Same $source (Get-Manifest $target))) { throw "The copy of Electron in $target does not match node_modules" }
}
Remove-Item env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Start-Process -FilePath (Join-Path $target "electron.exe") -ArgumentList ('"' + $app + '"') -WorkingDirectory $app
