Unicode true
!include "MUI2.nsh"
Name "NullPuls Master"
OutFile "dist/NullPuls Master Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\NullPuls Master"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "build/icon.ico"
!define MUI_UNICON "build/icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\NullPuls Master.exe"
!define MUI_FINISHPAGE_RUN_TEXT "NullPuls Master jetzt starten"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "German"
VIProductVersion "1.0.0.0"
VIAddVersionKey /LANG=${LANG_GERMAN} "ProductName" "NullPuls Master"
VIAddVersionKey /LANG=${LANG_GERMAN} "FileDescription" "NullPuls Master Setup"
VIAddVersionKey /LANG=${LANG_GERMAN} "CompanyName" "NullPuls"
VIAddVersionKey /LANG=${LANG_GERMAN} "FileVersion" "1.17.0"
VIAddVersionKey /LANG=${LANG_GERMAN} "LegalCopyright" "NullPuls"
Section "Install"
  nsExec::Exec 'taskkill /IM "NullPuls Master.exe" /F'
  SetOutPath "$INSTDIR"
  File /r "dist/NullPuls Master-win32-x64/*.*"
  WriteUninstaller "$INSTDIR\Deinstallieren.exe"
  CreateShortcut "$DESKTOP\NullPuls Master.lnk" "$INSTDIR\NullPuls Master.exe"
  CreateShortcut "$SMPROGRAMS\NullPuls Master.lnk" "$INSTDIR\NullPuls Master.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\NullPulsMaster" "DisplayName" "NullPuls Master"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\NullPulsMaster" "DisplayIcon" "$INSTDIR\NullPuls Master.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\NullPulsMaster" "Publisher" "NullPuls"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\NullPulsMaster" "DisplayVersion" "1.17.0"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\NullPulsMaster" "UninstallString" '"$INSTDIR\Deinstallieren.exe"'
SectionEnd
Section "Uninstall"
  nsExec::Exec 'taskkill /IM "NullPuls Master.exe" /F'
  Delete "$DESKTOP\NullPuls Master.lnk"
  Delete "$SMPROGRAMS\NullPuls Master.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\NullPulsMaster"
SectionEnd
