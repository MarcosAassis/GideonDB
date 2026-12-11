; Encerra o Node desta instalação antes de copiar ou apagar os arquivos.
; O atualizador fecha o GideonDB com process::exit, e esse caminho não mata o
; host de drivers. O Node segue com koffi.node e os outros módulos nativos
; abertos, e o NSIS mostra "Error opening file for writing" em cada um.
; Só entra o processo que está usando o node.exe de $INSTDIR\driver-host.

Var GideonHostSession
Var GideonHostAttempt

!macro NSIS_HOOK_PREINSTALL
  !insertmacro GideonReleaseDriverHost
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro GideonReleaseDriverHost
!macroend

!macro GideonReleaseDriverHost
  !define GideonReleaseID ${__LINE__}

  ; Fecha o aplicativo primeiro. Se ele continuar aberto, recria o host.
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  StrCpy $GideonHostAttempt 0
  gideon_host_${GideonReleaseID}:
    !insertmacro RestartManager_StartSession $GideonHostSession
    ${If} $GideonHostSession == ""
      Goto gideon_host_fallback_${GideonReleaseID}
    ${EndIf}
    !insertmacro RestartManager_RegisterFile $GideonHostSession "$INSTDIR\driver-host\node.exe"
    ${If} $0 != 0
      !insertmacro RestartManager_EndSession $GideonHostSession
      Goto gideon_host_done_${GideonReleaseID}
    ${EndIf}
    ; 234 = ERROR_MORE_DATA: ainda há processo com esse executável aberto.
    System::Call 'RSTRTMGR::RmGetList(p $GideonHostSession, *i .r1, *i .r2, p 0, *i .r3) i .r0'
    ${If} $0 != 234
      !insertmacro RestartManager_EndSession $GideonHostSession
      Goto gideon_host_done_${GideonReleaseID}
    ${EndIf}
    System::Call 'RSTRTMGR::RmShutdown(p $GideonHostSession, i ${RmForceShutdown}, p 0) i .r0'
    !insertmacro RestartManager_EndSession $GideonHostSession
    Sleep 500
    IntOp $GideonHostAttempt $GideonHostAttempt + 1
    ${If} $GideonHostAttempt < 8
      Goto gideon_host_${GideonReleaseID}
    ${EndIf}

  gideon_host_fallback_${GideonReleaseID}:
    ; O Restart Manager não abriu sessão. Encerra só o Node deste diretório.
    nsExec::Exec `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command "Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith('$INSTDIR\driver-host\', [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
    Pop $0
    Sleep 500

  gideon_host_done_${GideonReleaseID}:
  !undef GideonReleaseID
!macroend
