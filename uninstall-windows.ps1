# uninstall-windows.ps1 — удаляет то, что поставил install-windows.ps1.
#   powershell -ExecutionPolicy Bypass -File .\uninstall-windows.ps1
# Статистику скриншотов (%LOCALAPPDATA%\hubstaff-watcher) не трогает.

$ErrorActionPreference = 'Stop'

$HostName = 'com.local.native_tab_switcher'
$Dest     = Join-Path $env:LOCALAPPDATA 'firefox-watcher'
$RegKey   = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"

if (Test-Path $RegKey) { Remove-Item -Path $RegKey -Force; Write-Host "Удалён ключ $RegKey" }
if (Test-Path $Dest)   { Remove-Item -Path $Dest -Recurse -Force; Write-Host "Удалена папка $Dest" }

Write-Host 'Готово. Статистика осталась в %LOCALAPPDATA%\hubstaff-watcher.'
