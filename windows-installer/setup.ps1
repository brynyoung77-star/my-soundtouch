# Called by the My SoundTouch installer/uninstaller. Not meant to be run by hand.
param(
  [Parameter(Mandatory = $true)][ValidateSet('install', 'uninstall', 'restart', 'purge')][string]$Action,
  [Parameter(Mandatory = $true)][string]$AppDir
)
$ErrorActionPreference = 'Continue'
$TaskName = 'My SoundTouch'
$Exe = Join-Path $AppDir 'MySoundTouch.exe'
$Launcher = Join-Path $AppDir 'launcher.js'
$DataDir = Join-Path $env:ProgramData 'MySoundTouch'

function Say($m) { Write-Output $m }

function Stop-Everything {
  $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($t) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }
  # This app (installed version) ...
  Get-Process -Name 'MySoundTouch' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  # ... and the older Node.js + .bat version (node.exe running server.js).
  # Only the node.exe that is listening on the app's port 8095, so other Node programs are left alone.
  Get-NetTCPConnection -LocalPort 8095 -State Listen -ErrorAction SilentlyContinue |
    ForEach-Object { Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue } |
    Where-Object { $_.ProcessName -eq 'node' } | Select-Object -Unique |
    ForEach-Object { Say "Stopping the old version (process $($_.Id))"; Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 1
}

function Find-OldFolders {
  $dirs = @()
  $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($t) {
    foreach ($a in $t.Actions) {
      $p = ("" + $a.Execute).Trim('"', ' ')
      if ($p -like '*run-server.bat') { $dirs += (Split-Path $p -Parent) }
      if ($a.WorkingDirectory) { $dirs += ("" + $a.WorkingDirectory).Trim('"', ' ') }
    }
  }
  $dirs += @('C:\MySoundTouch', 'C:\my-soundtouch', 'C:\MySoundTouch\my-soundtouch', (Join-Path $env:SystemDrive 'my-soundtouch'))
  $dirs | Where-Object { $_ -and ($_ -ne $AppDir) -and (Test-Path (Join-Path $_ 'server.js')) } | Select-Object -Unique
}

function Migrate {
  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
  $target = Join-Path $DataDir 'config.json'
  foreach ($d in Find-OldFolders) {
    Say "Found the older version in $d"
    $old = Join-Path $d 'data\config.json'
    if ((Test-Path $old) -and -not (Test-Path $target)) {
      Copy-Item $old $target -Force
      Say "Copied your presets and settings from $old"
    } elseif (Test-Path $old) {
      Say "Kept the presets already in $DataDir (did not copy from $d)"
    }
    $ff = Join-Path $d 'ffmpeg.exe'
    if ((Test-Path $ff) -and -not (Test-Path (Join-Path $DataDir 'ffmpeg.exe'))) {
      Copy-Item $ff (Join-Path $DataDir 'ffmpeg.exe') -Force
      Say "Copied ffmpeg.exe"
    }
    $runner = Join-Path $d 'run-server.bat'
    if (Test-Path $runner) { Remove-Item $runner -Force -ErrorAction SilentlyContinue }
  }
}

function Remove-AutostartAndFirewall {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Get-NetFirewallRule -DisplayName $TaskName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
}

function Install-Autostart {
  $action = New-ScheduledTaskAction -Execute $Exe -Argument ('"' + $Launcher + '"') -WorkingDirectory $AppDir
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $trigger.Delay = 'PT30S'
  $principal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $TaskName -Description 'Runs My SoundTouch in the background so your phone can control the speaker.' `
    -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  Say 'Set My SoundTouch to start with Windows'
}

function Install-Firewall {
  Get-NetFirewallRule -DisplayName $TaskName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
  New-NetFirewallRule -DisplayName $TaskName -Description 'Lets phones on your home network reach My SoundTouch.' `
    -Direction Inbound -Action Allow -Program $Exe -RemoteAddress LocalSubnet -Profile Any | Out-Null
  Say 'Allowed My SoundTouch through Windows Firewall (home network only)'
}

function Start-AndWait {
  Start-ScheduledTask -TaskName $TaskName
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri 'http://127.0.0.1:8095/api/addresses'
      if ($r.StatusCode -eq 200) { Say 'My SoundTouch is running'; return }
    } catch {}
  }
  Say "My SoundTouch is taking a while to start. Check $DataDir\log.txt if the page does not open."
}

switch ($Action) {
  'install' {
    Stop-Everything
    Migrate
    Install-Firewall
    Install-Autostart
    Start-AndWait
  }
  'restart' { Stop-Everything; Start-AndWait }
  'uninstall' { Stop-Everything; Remove-AutostartAndFirewall; Say 'Removed autostart and firewall rule' }
  'purge' { if (Test-Path $DataDir) { Remove-Item $DataDir -Recurse -Force -ErrorAction SilentlyContinue; Say 'Removed presets and settings' } }
}
exit 0
