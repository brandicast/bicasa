!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    ; 僅在驗明為 Bicasa 自身本機資料目錄時才清除 %LOCALAPPDATA%\Bicasa
    ; 絕不讀取或更動任何使用者相片、圖庫目錄或跨磁碟自訂目錄
    ${If} ${FileExists} "$LOCALAPPDATA\Bicasa\.bicasa-storage-dir"
    ${OrIf} ${FileExists} "$LOCALAPPDATA\Bicasa\bicasa.db"
      RmDir /r "$LOCALAPPDATA\Bicasa"
    ${EndIf}
  ${EndIf}
!macroend
