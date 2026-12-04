; My SoundTouch Windows installer (NSIS 3). Built by build.sh; see BUILDING.md.
Unicode true
ManifestDPIAware true
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef STAGE
  !define STAGE "stage"
!endif
!ifndef OUTFILE
  !define OUTFILE "MySoundTouch-Setup.exe"
!endif

!define APPNAME "My SoundTouch"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\MySoundTouch"
!define URL_LOCAL "http://localhost:8095/"

Name "${APPNAME}"
OutFile "${OUTFILE}"
InstallDir "$PROGRAMFILES64\${APPNAME}"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show
BrandingText "${APPNAME} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "FileDescription" "${APPNAME} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "MIT licence. Not made by or affiliated with Bose."

!define MUI_ICON "app.ico"
!define MUI_UNICON "app.ico"
!define MUI_ABORTWARNING

!define MUI_WELCOMEPAGE_TITLE "Install ${APPNAME}"
!define MUI_WELCOMEPAGE_TEXT "This sets up ${APPNAME} on this computer so you can control your SoundTouch speaker from your phone, over your home Wi-Fi.$\r$\n$\r$\nIt will:$\r$\n  - run quietly in the background and start with Windows$\r$\n  - let phones on your home network reach it (one firewall rule)$\r$\n  - keep any presets from an earlier version$\r$\n$\r$\nNothing else needs installing.$\r$\n$\r$\n${APPNAME} is not made by or affiliated with Bose."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_TITLE "${APPNAME} is running"
!define MUI_FINISHPAGE_TEXT "It will start by itself whenever this computer turns on.$\r$\n$\r$\nNext, open the app on your phone. The page that opens shows the address and a QR code to scan.$\r$\n$\r$\nYou can find that page again in the Start menu under ${APPNAME}."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Show the phone address and QR code"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenWelcome
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var PS

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "${APPNAME} needs 64-bit Windows 10 or 11."
    Abort
  ${EndIf}
  SetRegView 64
  ReadRegStr $0 HKLM "${UNINSTKEY}" "InstallLocation"
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Function un.onInit
  SetRegView 64
FunctionEnd

!macro RunSetup ACTION
  ${DisableX64FSRedirection}
  StrCpy $PS "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToLog '"$PS" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\setup.ps1" -Action ${ACTION} -AppDir "$INSTDIR"'
  Pop $0
  ${EnableX64FSRedirection}
!macroend

Section "Install"
  SetShellVarContext all
  SetOutPath "$INSTDIR"
  ; Stop a running copy before replacing files (upgrade or the older .bat version).
  ${If} ${FileExists} "$INSTDIR\setup.ps1"
    DetailPrint "Stopping the running copy..."
    !insertmacro RunSetup uninstall
  ${EndIf}
  File "setup.ps1"
  DetailPrint "Copying files..."
  RMDir /r "$INSTDIR\public"
  RMDir /r "$INSTDIR\lib"
  File /r "${STAGE}\*.*"
  File "app.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; Start menu
  CreateDirectory "$SMPROGRAMS\${APPNAME}"
  WriteINIStr "$SMPROGRAMS\${APPNAME}\${APPNAME}.url" "InternetShortcut" "URL" "${URL_LOCAL}"
  WriteINIStr "$SMPROGRAMS\${APPNAME}\${APPNAME}.url" "InternetShortcut" "IconFile" "$INSTDIR\app.ico"
  WriteINIStr "$SMPROGRAMS\${APPNAME}\${APPNAME}.url" "InternetShortcut" "IconIndex" "0"
  WriteINIStr "$SMPROGRAMS\${APPNAME}\Phone setup (QR code).url" "InternetShortcut" "URL" "${URL_LOCAL}welcome.html"
  WriteINIStr "$SMPROGRAMS\${APPNAME}\Phone setup (QR code).url" "InternetShortcut" "IconFile" "$INSTDIR\app.ico"
  WriteINIStr "$SMPROGRAMS\${APPNAME}\Phone setup (QR code).url" "InternetShortcut" "IconIndex" "0"
  CreateShortcut "$SMPROGRAMS\${APPNAME}\Restart ${APPNAME}.lnk" "$INSTDIR\restart.cmd" "" "$INSTDIR\app.ico" 0 SW_SHOWMINIMIZED
  CreateShortcut "$SMPROGRAMS\${APPNAME}\Presets, settings and log.lnk" "$COMMONPROGRAMDATA\MySoundTouch"

  ; Add/Remove Programs
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINSTKEY}" "Publisher" "${APPNAME}"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\app.ico"
  WriteRegStr HKLM "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKLM "${UNINSTKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKLM "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINSTKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKLM "${UNINSTKEY}" "EstimatedSize" "$0"

  DetailPrint "Setting up autostart and firewall, and starting ${APPNAME}..."
  !insertmacro RunSetup install
SectionEnd

Function OpenWelcome
  ; Opened through Explorer so the browser does not run with admin rights.
  Exec '"$WINDIR\explorer.exe" "${URL_LOCAL}welcome.html"'
FunctionEnd

Section "Uninstall"
  SetShellVarContext all
  DetailPrint "Stopping ${APPNAME} and removing autostart and firewall rule..."
  !insertmacro RunSetup uninstall
  ${IfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your presets and settings?$\r$\n$\r$\nChoose No to keep them in case you install ${APPNAME} again." IDNO keep
    !insertmacro RunSetup purge
    keep:
  ${EndIf}
  RMDir /r "$SMPROGRAMS\${APPNAME}"
  DeleteRegKey HKLM "${UNINSTKEY}"
  SetOutPath "$TEMP"
  RMDir /r "$INSTDIR"
SectionEnd
