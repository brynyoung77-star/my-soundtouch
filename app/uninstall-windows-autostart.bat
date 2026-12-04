@echo off
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
schtasks /End /TN "My SoundTouch" >nul 2>&1
schtasks /Delete /F /TN "My SoundTouch"
taskkill /F /FI "WINDOWTITLE eq My SoundTouch" >nul 2>&1
netsh advfirewall firewall delete rule name="My SoundTouch" >nul 2>&1
echo My SoundTouch will no longer start automatically. Your presets are kept in the data folder.
echo (If it is still running, restart the computer or end "node.exe" in Task Manager.)
pause
