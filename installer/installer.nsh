!macro customInstall
  ; The local model engine needs Microsoft's Visual C++ runtime. Most PCs have it.
  ; Sysnative is the 64-bit system folder as seen from this 32-bit installer.
  ${IfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
    ${IfNot} ${FileExists} "$WINDIR\Sysnative\msvcp140.dll"
    ${OrIfNot} ${FileExists} "$WINDIR\Sysnative\vcruntime140.dll"
    ${OrIfNot} ${FileExists} "$WINDIR\Sysnative\vcruntime140_1.dll"
      MessageBox MB_YESNO|MB_ICONQUESTION "Jarvis is installed.$\r$\n$\r$\nTo run AI models on this PC, Windows also needs the free Microsoft Visual C++ runtime. Cloud models work without it.$\r$\n$\r$\nDownload it from Microsoft now?" IDNO +2
      ExecShell "open" "https://aka.ms/vs/17/release/vc_redist.x64.exe"
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    ; Remove "Start with Windows", but only if it starts this copy of Jarvis.
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.jarvis.desktop"
    StrLen $1 "$INSTDIR\"
    StrCpy $2 $0 $1
    StrCpy $3 $0 $1 1
    ${If} $2 == "$INSTDIR\"
    ${OrIf} $3 == "$INSTDIR\"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.jarvis.desktop"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "com.jarvis.desktop"
    ${EndIf}
    ${IfNot} ${Silent}
    ${AndIf} ${FileExists} "$LOCALAPPDATA\Jarvis\*.*"
      MessageBox MB_OK|MB_ICONINFORMATION "Your chats, settings and downloaded models are kept in:$\r$\n$\r$\n$LOCALAPPDATA\Jarvis$\r$\n$\r$\nDelete that folder yourself if you no longer need them."
    ${EndIf}
  ${EndIf}
!macroend
