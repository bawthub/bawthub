; TASK-3803: what Tauri's Windows setup doesn't do by itself. Tauri inserts
; these macros into its own script; PREFINISHPAGE is the one that sits outside
; a section after its pages, so the extra functions live there.

; The avatar is always on top, so setup and uninstall are too: opened later,
; they sit in front of it and it can't hide their choices.
!macro KeepInFront
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p -1, i 0, i 0, i 0, i 0, i 0x13)'
!macroend

!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_CUSTOMFUNCTION_GUIINIT SetupOpens
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.UninstallOpens
  Function un.UninstallOpens
    !insertmacro KeepInFront
  FunctionEnd

  ; Running a newer setup over an older copy: "update it" is already chosen,
  ; not "remove the old version first".
  Function SetupOpens
    !insertmacro KeepInFront
    Push $0
    ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    ${If} $0 != ""
      nsis_tauri_utils::SemverCompare "${VERSION}" $0
      Pop $0
      ${If} $0 = 1
        StrCpy $ReinstallPageCheck 2
      ${EndIf}
    ${EndIf}
    Pop $0
  FunctionEnd

  ; An update from inside the app that could not finish: closing setup's
  ; "Installation Aborted" page reopens the version that is still installed,
  ; which then says so.
  Function .onInstFailed
    ${If} $UpdateMode = 1
    ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      Exec '"$INSTDIR\${MAINBINARYNAME}.exe"'
    ${EndIf}
  FunctionEnd
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    ; "Always let bots use this computer" ends here, also when the other
    ; settings are kept: installing again must not bring it back.
    Delete "$APPDATA\${BUNDLEID}\control.json"
    ; The browser part of the app can hold its files for a moment after the
    ; app closes, so a chosen "remove my settings" is retried until it's done.
    ${If} $DeleteAppDataCheckboxState = 1
      ${For} $0 1 20
        ${IfNot} ${FileExists} "$LOCALAPPDATA\${BUNDLEID}\*.*"
        ${AndIfNot} ${FileExists} "$APPDATA\${BUNDLEID}\*.*"
          ${Break}
        ${EndIf}
        Sleep 500
        RmDir /r "$APPDATA\${BUNDLEID}"
        RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
      ${Next}
    ${EndIf}
    DeleteRegKey HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"
  ${EndIf}
!macroend
