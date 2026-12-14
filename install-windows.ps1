# install-windows.ps1 — TestBor: watcher и Native Messaging host для Windows.
#
# Запуск из корня репозитория (PowerShell):
#   powershell -ExecutionPolicy Bypass -File .\install-windows.ps1
#
# Что делает:
#   1. находит Python 3;
#   2. копирует watcher.py, nm_host.py, test_host.py в %LOCALAPPDATA%\firefox-watcher;
#   3. создаёт nm_host.bat (Firefox на Windows не запускает .py напрямую)
#      и start-watcher.cmd;
#   4. пишет манифест хоста и регистрирует его в
#      HKCU\Software\Mozilla\NativeMessagingHosts\com.local.native_tab_switcher.
#
# Права администратора не нужны: всё ставится в профиль пользователя.

$ErrorActionPreference = 'Stop'

$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$HostName   = 'com.local.native_tab_switcher'
$Dest       = Join-Path $env:LOCALAPPDATA 'firefox-watcher'
$HostDir    = Join-Path $Dest 'native-host'
$Manifest   = Join-Path $HostDir "$HostName.json"
$RegKey     = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"

Write-Host '======================================'
Write-Host ' TestBor — установка для Windows'
Write-Host '======================================'

# ---------- [1/4] Python ----------
Write-Host '[1/4] Ищу Python 3...'

# Предпочитаем лаунчер py.exe: он лежит в C:\Windows, путь без кириллицы.
$PyCmd = $null
if (Get-Command py.exe -ErrorAction SilentlyContinue) {
    try {
        $null = & py.exe -3 -c 'import sys' 2>$null
        if ($LASTEXITCODE -eq 0) { $PyCmd = 'py.exe -3' }
    } catch { }
}
if (-not $PyCmd) {
    $exe = $null
    foreach ($name in 'python.exe', 'python3.exe') {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        # Заглушка из Microsoft Store (WindowsApps) Python не запускает.
        if ($cmd -and $cmd.Source -notlike '*\WindowsApps\*') { $exe = $cmd.Source; break }
    }
    if (-not $exe) {
        throw 'Python 3 не найден. Установи его с python.org (галка "Add python.exe to PATH") и запусти скрипт снова.'
    }
    $PyCmd = '"' + $exe + '"'
}
Write-Host "      Python: $PyCmd"

# ---------- [2/4] Копирование ----------
Write-Host "[2/4] Копирую файлы в $Dest ..."
New-Item -ItemType Directory -Force -Path $HostDir | Out-Null
Copy-Item (Join-Path $ProjectDir 'watcher\watcher.py')       (Join-Path $Dest 'watcher.py')       -Force
Copy-Item (Join-Path $ProjectDir 'native-host\nm_host.py')   (Join-Path $HostDir 'nm_host.py')    -Force
Copy-Item (Join-Path $ProjectDir 'native-host\test_host.py') (Join-Path $HostDir 'test_host.py')  -Force

# ---------- [3/4] Обёртки .bat/.cmd ----------
Write-Host '[3/4] Создаю nm_host.bat и start-watcher.cmd...'

# cmd.exe читает .bat в OEM-кодировке консоли — пишем в ней же,
# чтобы путь к Python с кириллицей не сломался.
$Oem = [System.Text.Encoding]::GetEncoding([int](Get-Culture).TextInfo.OEMCodePage)

$HostBat = Join-Path $HostDir 'nm_host.bat'
[System.IO.File]::WriteAllText($HostBat,
    "@echo off`r`n$PyCmd -u `"%~dp0nm_host.py`" %*`r`n", $Oem)

$StartCmd = Join-Path $Dest 'start-watcher.cmd'
[System.IO.File]::WriteAllText($StartCmd,
    "@echo off`r`ntitle Hubstaff Watcher`r`n$PyCmd -u `"%~dp0watcher.py`" %*`r`npause`r`n", $Oem)

# ---------- [4/4] Манифест и реестр ----------
Write-Host '[4/4] Регистрирую Native Messaging host в Firefox...'

$template = Get-Content -Raw -Encoding UTF8 (Join-Path $ProjectDir 'native-host\native-host-manifest.json') | ConvertFrom-Json
$template.path = $HostBat
$json = $template | ConvertTo-Json -Depth 5
# UTF-8 без BOM: Firefox не любит BOM в манифесте.
[System.IO.File]::WriteAllText($Manifest, $json, (New-Object System.Text.UTF8Encoding $false))

New-Item -Path $RegKey -Force | Out-Null
Set-Item -Path $RegKey -Value $Manifest

if ((Get-Item -Path $RegKey).GetValue('') -ne $Manifest) { throw 'Не удалось записать ключ реестра.' }

Write-Host ''
Write-Host 'Готово.'
Write-Host "  Хост:      $HostBat"
Write-Host "  Манифест:  $Manifest"
Write-Host "  Реестр:    $RegKey"
Write-Host "  Watcher:   $StartCmd"
Write-Host ''
Write-Host 'Дальше:'
Write-Host '  1. Перезапусти Firefox, загрузи TestBor Inspector и включи Tabs в попапе'
Write-Host '     (должно появиться «nm_host подключён»).'
Write-Host "  2. Проверка: $PyCmd `"$HostDir\test_host.py`""
Write-Host "  3. Запуск watcher: двойной клик по $StartCmd (остановить — закрыть окно)."
