; Encerra o Node desta instalação antes de copiar ou apagar os arquivos.
; O atualizador fecha o GideonDB com process::exit, e esse caminho não mata o
; host de drivers. O Node segue com o executável aberto, e o NSIS mostra
; "Error opening file for writing". O host do agente sobe este node.exe com o
; prefixo \\?\, e o Restart Manager não enxerga esse processo.
; Enquanto a cópia ocorre, a pasta fica sem permissão de execução para o
; processo não voltar e travar os arquivos seguintes.
; Outros node.exe da máquina não são encerrados.

Var GideonHostSession
Var GideonHostAttempt

!macro NSIS_HOOK_PREINSTALL
  !insertmacro GideonReleaseDriverHost
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro GideonAllowDriverHost
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro GideonReleaseDriverHost
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro GideonAllowDriverHost
!macroend

!macro GideonReleaseDriverHost
  !define GideonReleaseID ${__LINE__}

  ; Fecha o aplicativo primeiro. Se ele continuar aberto, recria o host.
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  IfFileExists "$INSTDIR\driver-host\node.exe" 0 gideon_host_done_${GideonReleaseID}
  StrCpy $GideonHostAttempt 0

  gideon_host_${GideonReleaseID}:
    !insertmacro RestartManager_StartSession $GideonHostSession
    ${If} $GideonHostSession != ""
      !insertmacro RestartManager_RegisterFile $GideonHostSession "$INSTDIR\driver-host\node.exe"
      ${If} $0 = 0
        System::Call 'RSTRTMGR::RmGetList(p $GideonHostSession, *i .r1, *i .r2, p 0, *i .r3) i .r0'
        ${If} $0 = 234
          System::Call 'RSTRTMGR::RmShutdown(p $GideonHostSession, i ${RmForceShutdown}, p 0) i .r0'
        ${EndIf}
      ${EndIf}
      !insertmacro RestartManager_EndSession $GideonHostSession
    ${EndIf}

    ; O caminho \\?\ não aparece para o Restart Manager. Compara o caminho sem esse prefixo.
    nsExec::Exec `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command "Get-CimInstance Win32_Process | Where-Object { $$p = $$_.ExecutablePath; if (-not $$p) { return $$false }; if ($$p.StartsWith('\\?\')) { $$p = $$p.Substring(4) }; $$p -ieq '$INSTDIR\driver-host\node.exe' } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
    Pop $0
    Sleep 400
    ClearErrors
    FileOpen $1 "$INSTDIR\driver-host\node.exe" a
    IfErrors gideon_host_locked_${GideonReleaseID} gideon_host_free_${GideonReleaseID}

    gideon_host_free_${GideonReleaseID}:
      FileClose $1
      Goto gideon_host_block_${GideonReleaseID}

    gideon_host_locked_${GideonReleaseID}:
      IntOp $GideonHostAttempt $GideonHostAttempt + 1
      ${If} $GideonHostAttempt < 10
        Goto gideon_host_${GideonReleaseID}
      ${EndIf}

    gideon_host_block_${GideonReleaseID}:
      nsExec::Exec `icacls "$INSTDIR\driver-host" /deny *S-1-1-0:(OI)(CI)(X)`
      Pop $0

  gideon_host_done_${GideonReleaseID}:
  !undef GideonReleaseID
!macroend

!macro GideonAllowDriverHost
  !define GideonAllowID ${__LINE__}
  IfFileExists "$INSTDIR\driver-host\*.*" 0 gideon_allow_done_${GideonAllowID}
  nsExec::Exec `icacls "$INSTDIR\driver-host" /remove:d *S-1-1-0 /T`
  Pop $0
  gideon_allow_done_${GideonAllowID}:
  !undef GideonAllowID
!macroend

!define MUI_CUSTOMFUNCTION_ABORT GideonRestoreDriverHost

Function .onInstFailed
  !insertmacro GideonAllowDriverHost
FunctionEnd

Function GideonRestoreDriverHost
  !insertmacro GideonAllowDriverHost
FunctionEnd
