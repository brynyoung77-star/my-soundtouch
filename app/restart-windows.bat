@echo off
rem Restarts My SoundTouch after an update (when it was set up with install-windows-autostart.bat).
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
echo Restarting My SoundTouch...
schtasks /End /TN "My SoundTouch" >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
timeout /t 2 >nul
schtasks /Run /TN "My SoundTouch"
if errorlevel 1 (
  echo The startup task was not found. Run install-windows-autostart.bat first.
) else (
  echo Done. Refresh the app on your phone in a few seconds.
)
timeout /t 5
