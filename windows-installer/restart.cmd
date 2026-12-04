@echo off
rem Restarts My SoundTouch (asks Windows for permission first).
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
set "D=%~dp0"
set "D=%D:~0,-1%"
echo Restarting My SoundTouch...
powershell -NoProfile -ExecutionPolicy Bypass -File "%D%\setup.ps1" -Action restart -AppDir "%D%"
timeout /t 4 >nul
