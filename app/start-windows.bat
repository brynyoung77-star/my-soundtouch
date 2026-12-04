@echo off
title My SoundTouch
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Please install the LTS version from https://nodejs.org and try again.
  pause
  exit /b 1
)
echo Starting My SoundTouch. Leave this window open. Close it to stop.
echo.
node server.js
pause
