@echo off
rem Makes My SoundTouch start automatically whenever this computer starts (even before anyone logs in).
net session >nul 2>&1
if errorlevel 1 (
  echo Asking Windows for permission...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d "%~dp0"
set "APPDIR=%~dp0"
if "%APPDIR:~-1%"=="\" set "APPDIR=%APPDIR:~0,-1%"
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODEEXE set "NODEEXE=%%i"
if not defined NODEEXE (
  echo Node.js is not installed. Please install the LTS version from https://nodejs.org first.
  pause
  exit /b 1
)
if not exist "%APPDIR%\data" mkdir "%APPDIR%\data"

rem Small launcher the startup task runs.
echo @echo off> "%APPDIR%\run-server.bat"
echo cd /d "%APPDIR%">> "%APPDIR%\run-server.bat"
echo "%NODEEXE%" server.js ^> "%APPDIR%\data\log.txt" 2^>^&1 >> "%APPDIR%\run-server.bat"
schtasks /Create /F /TN "My SoundTouch" /SC ONSTART /RU SYSTEM /RL HIGHEST /DELAY 0000:30 /TR "\"%APPDIR%\run-server.bat\""
if errorlevel 1 ( echo Could not create the startup task. & pause & exit /b 1 )
rem Windows stops scheduled tasks after 3 days by default (and on battery power). Turn that off, and restart the server if it fails.
powershell -NoProfile -Command "$ErrorActionPreference='Stop'; $s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1); Set-ScheduledTask -TaskName 'My SoundTouch' -Settings $s | Out-Null"
if errorlevel 1 echo Warning: could not remove the 3-day time limit. The server may stop after 3 days; restart the computer if it does.

netsh advfirewall firewall delete rule name="My SoundTouch" >nul 2>&1
netsh advfirewall firewall add rule name="My SoundTouch" dir=in action=allow protocol=TCP localport=8095 profile=private,domain >nul
netsh advfirewall firewall add rule name="My SoundTouch" dir=in action=allow program="%NODEEXE%" protocol=UDP profile=private,domain >nul

schtasks /Run /TN "My SoundTouch" >nul
echo.
echo Done. My SoundTouch is running now and will start by itself whenever this computer turns on.
echo On your phone, open:  http://THIS-COMPUTERS-IP:8095
echo (The addresses are listed in data\log.txt after a few seconds.)
timeout /t 5 >nul
type "%APPDIR%\data\log.txt" 2>nul
echo.
pause
