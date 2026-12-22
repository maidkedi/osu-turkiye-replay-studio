; Eski sürümler ayarları ve videoları kurulum klasöründeki "data" içinde tutuyordu. Güncellemede
; eski kaldırıcı o klasörü tamamen sildiği için, veriler ondan önce %APPDATA% altına taşınır.
; Uygulama kuruluysa aynı yeri kullanır (apps/desktop/electron/paths.ts, getAppRoots).

!include LogicLib.nsh

!ifndef OLD_DATA_TARGET
  !define OLD_DATA_TARGET "$APPDATA\${PRODUCT_FILENAME}"
!endif

!ifndef BUILD_UNINSTALLER
  ; customCheckAppRunning tanımlanınca electron-builder bunları eklemiyor; _CHECK_APP_RUNNING ister.
  !include "getProcessInfo.nsh"
  Var pid

  Function moveOldDataFolder
    ; Girdi: $R6 = "assets" ya da "workspace", $R7 = eski data klasörü, $R8 = yeni klasör
    ${IfNot} ${FileExists} "$R7\$R6\*.*"
      Return
    ${EndIf}

    ; Hedef doluysa üzerine yazma, yanına koy.
    StrCpy $R9 "$R8\$R6"
    StrCpy $R5 0
    ${While} ${FileExists} "$R9\*.*"
      IntOp $R5 $R5 + 1
      StrCpy $R9 "$R8\$R6-yedek-$R5"
    ${EndWhile}

    ClearErrors
    Rename "$R7\$R6" "$R9"
    ${IfNot} ${Errors}
      Return
    ${EndIf}

    ; Başka diskteyse taşınamaz, kopyalanır.
    ClearErrors
    CopyFiles /SILENT "$R7\$R6" "$R9"
    ${If} ${Errors}
      ; Yalnızca az önce oluşturulan yarım kopya silinir; asıl veriler eski yerinde.
      RMDir /r "$R9"
      MessageBox MB_OK|MB_ICONSTOP "Ayarlarınız ve videolarınız taşınamadı, bu yüzden güncelleme durduruldu. Hiçbir dosya silinmedi.$\r$\n$\r$\nUygulamayı ve açık videoları kapatıp yeniden deneyin.$\r$\n$\r$\n$R7" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  FunctionEnd

  Function rescueOldData
    Push $R5
    Push $R6
    Push $R7
    Push $R8
    Push $R9
    ReadRegStr $R7 HKCU "Software\${APP_GUID}" InstallLocation
    ${If} $R7 != ""
      StrCpy $R7 "$R7\data"
      StrCpy $R8 "${OLD_DATA_TARGET}"
      CreateDirectory "$R8"
      StrCpy $R6 "workspace"
      Call moveOldDataFolder
      StrCpy $R6 "assets"
      Call moveOldDataFolder
    ${EndIf}
    ClearErrors
    Pop $R9
    Pop $R8
    Pop $R7
    Pop $R6
    Pop $R5
  FunctionEnd

  ; Uygulama kapatıldıktan sonra, eski sürüm kaldırılmadan önce çalışır.
  !macro customCheckAppRunning
    !insertmacro IS_POWERSHELL_AVAILABLE
    !insertmacro _CHECK_APP_RUNNING
    Call rescueOldData
  !macroend

  ; "Tüm kullanıcılar" kurulumunda yukarıdaki adım atlanır; yönetici penceresi açılırken yapılır.
  !macro customInit
    ${If} ${UAC_IsInnerInstance}
      SetShellVarContext current
      Call rescueOldData
      SetShellVarContext all
    ${EndIf}
  !macroend
!endif
