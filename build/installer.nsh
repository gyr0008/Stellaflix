!ifndef MUI_BGCOLOR
  !define MUI_BGCOLOR "FFFFFF"
!endif
!ifndef MUI_TEXTCOLOR
  !define MUI_TEXTCOLOR "111217"
!endif
!ifndef MUI_DIRECTORYPAGE_BGCOLOR
  !define MUI_DIRECTORYPAGE_BGCOLOR "FFFFFF"
!endif
!ifndef MUI_DIRECTORYPAGE_TEXTCOLOR
  !define MUI_DIRECTORYPAGE_TEXTCOLOR "111217"
!endif
!ifndef MUI_INSTFILESPAGE_COLORS
  !define MUI_INSTFILESPAGE_COLORS "3257F7 FFFFFF"
!endif
!ifndef MUI_FINISHPAGE_LINK_COLOR
  !define MUI_FINISHPAGE_LINK_COLOR "3257F7"
!endif
!ifndef MUI_HEADERIMAGE
  !define MUI_HEADERIMAGE
!endif
!ifndef MUI_HEADERIMAGE_BITMAP_STRETCH
  !define MUI_HEADERIMAGE_BITMAP_STRETCH "FitControl"
!endif
!ifndef MUI_HEADERIMAGE_UNBITMAP_STRETCH
  !define MUI_HEADERIMAGE_UNBITMAP_STRETCH "FitControl"
!endif
!ifndef BUILD_UNINSTALLER
  !ifndef MUI_CUSTOMFUNCTION_GUIINIT
    !define MUI_CUSTOMFUNCTION_GUIINIT StellaflixGuiInit
  !endif
!endif

!include LogicLib.nsh
!include FileFunc.nsh
; 注意：不再 include StdUtils.nsh。electron-builder 生成的最终脚本里
; !addplugindir（注册 StdUtils 目录）与 !include "installer.nsh" 的先后由异步任务
; 完成顺序决定，用户脚本可能先于插件注册展开，StdUtils:: 会编译失败。
; /D= 解析改用 kernel32::GetCommandLineW（默认插件目录自带 System.dll，无需
; addplugindir）；完成页启动改用内建 ExecShell（本安装器强制当前用户模式，
; 不需要 StdUtils.ExecShellAsUser 的降权语义）。见 2026-12-13 真机取证。
!include nsDialogs.nsh
!include WinMessages.nsh

!ifndef STELLAFLIX_INSTALL_DIR_NAME
  !define STELLAFLIX_INSTALL_DIR_NAME "Stellaflix"
!endif
!ifndef STELLAFLIX_INSTALL_DIR_NAME_LOWER
  !define STELLAFLIX_INSTALL_DIR_NAME_LOWER "stellaflix"
!endif
!ifndef STELLAFLIX_INSTALL_MARKER
  !define STELLAFLIX_INSTALL_MARKER ".stellaflix-install-root"
!endif
!ifndef STELLAFLIX_MARKER_APP_ID
  !define STELLAFLIX_MARKER_APP_ID "com.stellaflix.desktop"
!endif
!ifndef STELLAFLIX_INSTALL_BRAND
  !define STELLAFLIX_INSTALL_BRAND "STELLAFLIX"
!endif
!ifndef STELLAFLIX_INSTALL_TITLE
  !define STELLAFLIX_INSTALL_TITLE "Stellaflix 安装"
!endif
!ifndef STELLAFLIX_INSTALL_NOTICE
  !define STELLAFLIX_INSTALL_NOTICE ""
!endif

!ifndef BUILD_UNINSTALLER
  Var StellaflixWelcomePage
  Var StellaflixHeroFont
  Var StellaflixTitleFont
  Var StellaflixBodyFont
  Var StellaflixSmallFont
  Var StellaflixDirectoryPage
  Var StellaflixDirectoryInput
  ; 显式 /D= 标记：1 表示本次安装由 /D= 指定最终目录，校验与目录页不再改写它。
  Var StellaflixExplicitInstallDirFlag
!endif

!macro customInit
  !ifndef BUILD_UNINSTALLER
    Call StellaflixUsePreferredInstallDir
    Call StellaflixDisableUnsafeOldUninstallers
    ${If} ${Silent}
      Call StellaflixValidateInstallDir
    ${EndIf}
  !endif
!macroend

!macro customInstall
  FileOpen $0 "$INSTDIR\${STELLAFLIX_INSTALL_MARKER}" w
  ${IfNot} ${Errors}
    FileWrite $0 "Stellaflix install root$\r$\n"
    FileWrite $0 "appId=${STELLAFLIX_MARKER_APP_ID}$\r$\n"
    FileClose $0
  ${EndIf}
!macroend

!macro customRemoveFiles
  Call un.StellaflixRemoveInstalledFiles
!macroend

!macro customWelcomePage
  Page custom StellaflixWelcomeShow
!macroend

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customPageAfterChangeDir
  Page custom StellaflixDirectoryShow StellaflixDirectoryLeave
!macroend

!macro customFinishPage
  !ifndef HIDE_RUN_AFTER_FINISH
    Function StellaflixFinishStartApp
      ${If} ${isUpdated}
        StrCpy $1 "--updated"
      ${Else}
        StrCpy $1 ""
      ${EndIf}
      ; 本安装器 customInstallMode 强制当前用户模式，安装进程本身不提权，
      ; 内建 ExecShell 即可以普通用户身份拉起应用（无需 StdUtils）。
      ExecShell "open" "$launchLink" $1
    FunctionEnd

    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StellaflixFinishStartApp"
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW StellaflixTintCommonControls
  !insertmacro MUI_PAGE_FINISH
!macroend

!ifndef BUILD_UNINSTALLER
Function StellaflixGuiInit
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4) i .r0'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 19, *i 1, i 4) i .r0'
  Call StellaflixTintCommonControls
FunctionEnd

Function StellaflixTintCommonControls
  SetCtlColors $HWNDPARENT "111217" "FFFFFF"

  GetDlgItem $0 $HWNDPARENT 1
  ${If} $0 <> 0
    SetCtlColors $0 "111217" "FFFFFF"
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 2
  ${If} $0 <> 0
    SetCtlColors $0 "111217" "FFFFFF"
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 3
  ${If} $0 <> 0
    SetCtlColors $0 "111217" "FFFFFF"
  ${EndIf}

  GetDlgItem $0 $HWNDPARENT 1028
  ${If} $0 <> 0
    SetCtlColors $0 "4B5263" "FFFFFF"
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1256
  ${If} $0 <> 0
    SetCtlColors $0 "4B5263" "FFFFFF"
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1034
  ${If} $0 <> 0
    SetCtlColors $0 "" "FFFFFF"
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1035
  ${If} $0 <> 0
    SetCtlColors $0 "" "FFFFFF"
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1037
  ${If} $0 <> 0
    SetCtlColors $0 "111217" "FFFFFF"
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1038
  ${If} $0 <> 0
    SetCtlColors $0 "4B5263" "FFFFFF"
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1039
  ${If} $0 <> 0
    SetCtlColors $0 "" "FFFFFF"
  ${EndIf}

  FindWindow $0 "#32770" "" $HWNDPARENT
  ${If} $0 <> 0
    SetCtlColors $0 "111217" "FFFFFF"

    GetDlgItem $1 $0 1000
    ${If} $1 <> 0
      SetCtlColors $1 "111217" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1001
    ${If} $1 <> 0
      SetCtlColors $1 "111217" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1004
    ${If} $1 <> 0
      SetCtlColors $1 "3257F7" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1006
    ${If} $1 <> 0
      SetCtlColors $1 "4B5263" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1016
    ${If} $1 <> 0
      SetCtlColors $1 "4B5263" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1019
    ${If} $1 <> 0
      SetCtlColors $1 "111217" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1020
    ${If} $1 <> 0
      SetCtlColors $1 "4B5263" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1023
    ${If} $1 <> 0
      SetCtlColors $1 "4B5263" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1024
    ${If} $1 <> 0
      SetCtlColors $1 "4B5263" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1027
    ${If} $1 <> 0
      SetCtlColors $1 "111217" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1201
    ${If} $1 <> 0
      SetCtlColors $1 "111217" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1202
    ${If} $1 <> 0
      SetCtlColors $1 "4B5263" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1203
    ${If} $1 <> 0
      SetCtlColors $1 "111217" "FFFFFF"
    ${EndIf}
    GetDlgItem $1 $0 1204
    ${If} $1 <> 0
      SetCtlColors $1 "4B5263" "FFFFFF"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function StellaflixUsePreferredInstallDir
  ; /D= 解析：NSIS stub 的 $CMDLINE/${GetParameters} 在存在 /S 时会丢失其后全部参数
  ; （2026-12-13 真机取证），因此用 kernel32::GetCommandLineW 读完整命令行，
  ; 再手写扫描 /D=/d=。System.dll 位于 NSIS 默认插件目录，编译期可直接调用。
  StrCpy $R5 "0"
  System::Call 'kernel32::GetCommandLineW() w.s'
  Pop $R1
  Push $R1
  Call StellaflixExtractDParameter
  Pop $R2
  ${If} $R2 != ""
    StrCpy $INSTDIR "$R2"
    StrCpy $R5 "1"
    ; 显式 /D= 视为最终安装目录（electron-builder/NSIS 官方约定）：仅去掉尾部反斜杠，
    ; 不再追加应用名，保证 /S /D=<dir> 的内容精确落在 <dir>。
    Push "$INSTDIR"
    Call StellaflixTrimInstallDir
    Pop $INSTDIR
  ${Else}
    Call StellaflixUseRegisteredInstallDir
    Pop $R3
    ${If} $R3 != "1"
      Call StellaflixUseFirstAvailableInstallDir
    ${EndIf}
    ; 守卫：静默安装显式带了 /D= 却没解析出目录时，拒绝把内容装到默认位置。
    ${If} ${Silent}
      Push "$R1"
      Call StellaflixCmdLineHasInstallDirFlag
      Pop $R0
      StrCpy $R9 "$R0"
      ${If} $R9 == "1"
        SetErrorLevel 3
        Abort
      ${EndIf}
    ${EndIf}
    Push "$INSTDIR"
    Call StellaflixNormalizeInstallDir
    Pop $INSTDIR
  ${EndIf}
  ; 记录本次是否由显式 /D= 指定最终目录，供 Validate 与目录页判断。
  StrCpy $StellaflixExplicitInstallDirFlag "$R5"
FunctionEnd

Function StellaflixExtractDParameter
  ; 栈顶传入参数串，返回其后的 /D=/d= 值（找不到返回空串）。
  ; 手写扫描：StrFunc.nsh 的 ${StrStr} 宏与 NSIS 3.0.4.1 参数语法不兼容。
  Pop $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  StrCpy $R4 "$R0"
  StrCpy $R0 ""
  StrLen $R1 "$R4"
  IntOp $R2 $R1 - 3
  ${If} $R2 < 0
    Goto sf_dpar_done
  ${EndIf}
sf_dpar_loop:
  StrCpy $R3 "$R4" 3 $R2
  ${If} $R3 == "/D="
  ${OrIf} $R3 == "/d="
    IntOp $R3 $R2 + 3
    StrCpy $R0 "$R4" "" $R3
    Goto sf_dpar_done
  ${EndIf}
  IntOp $R2 $R2 - 1
  ${If} $R2 >= 0
    Goto sf_dpar_loop
  ${EndIf}
sf_dpar_done:
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Push $R0
FunctionEnd

Function StellaflixCmdLineHasInstallDirFlag
  ; 栈顶传入待查字符串，返回 "1"（含 /D= 或 /d=）/"0"。
  ; 手写扫描：StrFunc.nsh 的 ${StrStr} 宏与 NSIS 3.0.4.1 参数语法不兼容。
  Pop $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  StrCpy $R4 "0"
  StrLen $R1 "$R0"
  IntOp $R2 $R1 - 3
  ${If} $R2 < 0
    Goto sf_flag_done
  ${EndIf}
sf_flag_loop:
  StrCpy $R3 "$R0" 3 $R2
  ${If} $R3 == "/D="
  ${OrIf} $R3 == "/d="
    StrCpy $R4 "1"
    Goto sf_flag_done
  ${EndIf}
  IntOp $R2 $R2 - 1
  ${If} $R2 >= 0
    Goto sf_flag_loop
  ${EndIf}
sf_flag_done:
  StrCpy $R0 "$R4"
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Push $R0
FunctionEnd

Function StellaflixUseFirstAvailableInstallDir
  IfFileExists "D:\*.*" driveD 0
  IfFileExists "E:\*.*" driveE 0
  IfFileExists "F:\*.*" driveF 0
  IfFileExists "G:\*.*" driveG 0
  IfFileExists "H:\*.*" driveH 0
  IfFileExists "I:\*.*" driveI 0
  IfFileExists "J:\*.*" driveJ 0
  IfFileExists "K:\*.*" driveK 0
  IfFileExists "L:\*.*" driveL 0
  IfFileExists "M:\*.*" driveM 0
  IfFileExists "N:\*.*" driveN 0
  IfFileExists "O:\*.*" driveO 0
  IfFileExists "P:\*.*" driveP 0
  IfFileExists "Q:\*.*" driveQ 0
  IfFileExists "R:\*.*" driveR 0
  IfFileExists "S:\*.*" driveS 0
  IfFileExists "T:\*.*" driveT 0
  IfFileExists "U:\*.*" driveU 0
  IfFileExists "V:\*.*" driveV 0
  IfFileExists "W:\*.*" driveW 0
  IfFileExists "X:\*.*" driveX 0
  IfFileExists "Y:\*.*" driveY 0
  IfFileExists "Z:\*.*" driveZ 0
  StrCpy $INSTDIR "C:\${STELLAFLIX_INSTALL_DIR_NAME}"
  Return

  driveD:
    StrCpy $INSTDIR "D:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveE:
    StrCpy $INSTDIR "E:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveF:
    StrCpy $INSTDIR "F:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveG:
    StrCpy $INSTDIR "G:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveH:
    StrCpy $INSTDIR "H:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveI:
    StrCpy $INSTDIR "I:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveJ:
    StrCpy $INSTDIR "J:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveK:
    StrCpy $INSTDIR "K:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveL:
    StrCpy $INSTDIR "L:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveM:
    StrCpy $INSTDIR "M:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveN:
    StrCpy $INSTDIR "N:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveO:
    StrCpy $INSTDIR "O:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveP:
    StrCpy $INSTDIR "P:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveQ:
    StrCpy $INSTDIR "Q:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveR:
    StrCpy $INSTDIR "R:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveS:
    StrCpy $INSTDIR "S:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveT:
    StrCpy $INSTDIR "T:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveU:
    StrCpy $INSTDIR "U:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveV:
    StrCpy $INSTDIR "V:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveW:
    StrCpy $INSTDIR "W:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveX:
    StrCpy $INSTDIR "X:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveY:
    StrCpy $INSTDIR "Y:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
  driveZ:
    StrCpy $INSTDIR "Z:\${STELLAFLIX_INSTALL_DIR_NAME}"
    Return
FunctionEnd

Function StellaflixHasPreferredInstallDrive
  IfFileExists "D:\*.*" hasPreferred 0
  IfFileExists "E:\*.*" hasPreferred 0
  IfFileExists "F:\*.*" hasPreferred 0
  IfFileExists "G:\*.*" hasPreferred 0
  IfFileExists "H:\*.*" hasPreferred 0
  IfFileExists "I:\*.*" hasPreferred 0
  IfFileExists "J:\*.*" hasPreferred 0
  IfFileExists "K:\*.*" hasPreferred 0
  IfFileExists "L:\*.*" hasPreferred 0
  IfFileExists "M:\*.*" hasPreferred 0
  IfFileExists "N:\*.*" hasPreferred 0
  IfFileExists "O:\*.*" hasPreferred 0
  IfFileExists "P:\*.*" hasPreferred 0
  IfFileExists "Q:\*.*" hasPreferred 0
  IfFileExists "R:\*.*" hasPreferred 0
  IfFileExists "S:\*.*" hasPreferred 0
  IfFileExists "T:\*.*" hasPreferred 0
  IfFileExists "U:\*.*" hasPreferred 0
  IfFileExists "V:\*.*" hasPreferred 0
  IfFileExists "W:\*.*" hasPreferred 0
  IfFileExists "X:\*.*" hasPreferred 0
  IfFileExists "Y:\*.*" hasPreferred 0
  IfFileExists "Z:\*.*" hasPreferred 0
  Push "0"
  Return

  hasPreferred:
    Push "1"
    Return
FunctionEnd

Function StellaflixNormalizeInstallDir
  Exch $0
  Push "$0"
  Call StellaflixTrimInstallDir
  Pop $0
  StrLen $4 "${STELLAFLIX_INSTALL_DIR_NAME}"
  StrLen $1 "$0"
  ${If} $1 == 2
    StrCpy $2 "$0" 1 1
    ${If} $2 == ":"
      StrCpy $0 "$0\${STELLAFLIX_INSTALL_DIR_NAME}"
    ${EndIf}
  ${ElseIf} $1 == 3
    StrCpy $2 "$0" 1 1
    StrCpy $3 "$0" 1 2
    ${If} $2 == ":"
    ${AndIf} $3 == "\"
      StrCpy $0 "$0${STELLAFLIX_INSTALL_DIR_NAME}"
    ${EndIf}
  ${EndIf}

  StrLen $1 "$0"
  IntOp $5 $4 + 1
  StrCpy $2 "$0" $5 -$5
  ${If} $1 < $5
  ${OrIf} $2 != "\${STELLAFLIX_INSTALL_DIR_NAME}"
  ${AndIf} $2 != "\${STELLAFLIX_INSTALL_DIR_NAME_LOWER}"
    StrCpy $0 "$0\${STELLAFLIX_INSTALL_DIR_NAME}"
  ${EndIf}
  Exch $0
FunctionEnd

Function StellaflixTrimInstallDir
  Exch $0

  trim:
    StrLen $1 "$0"
    ${If} $1 > 3
      StrCpy $2 "$0" 1 -1
      ${If} $2 == "\"
        StrCpy $0 "$0" -1
        Goto trim
      ${EndIf}
    ${EndIf}

  Exch $0
FunctionEnd

Function StellaflixInstallDirLooksOwned
  Exch $0
  StrCpy $1 "0"

  IfFileExists "$0\${STELLAFLIX_INSTALL_MARKER}" 0 +2
    StrCpy $1 "1"

  StrCpy $0 "$1"
  Exch $0
FunctionEnd

Function StellaflixExistingInstallPathCanBeAdopted
  Exch $0
  StrCpy $1 "0"

  ${If} $0 == ""
    Goto done
  ${EndIf}

  Push "$0"
  Call StellaflixTrimInstallDir
  Pop $2
  ${If} $2 == ""
    Goto done
  ${EndIf}

  Push "$2"
  Call StellaflixNormalizeInstallDir
  Pop $3
  ${If} $2 != $3
    Goto done
  ${EndIf}

  IfFileExists "$2\*.*" 0 done
  IfFileExists "$2\${STELLAFLIX_INSTALL_MARKER}" adopt 0
  IfFileExists "$2\${PRODUCT_FILENAME}.exe" adopt 0
  IfFileExists "$2\resources\app.asar" adopt 0
  IfFileExists "$2\resources\app\package.json" adopt 0
  IfFileExists "$2\resources\app\server.js" adopt 0
  Goto done

  adopt:
    StrCpy $1 "1"

  done:
    StrCpy $0 "$1"
    Exch $0
FunctionEnd

Function StellaflixUseRegisteredInstallDir
  ReadRegStr $0 HKCU "Software\${APP_GUID}" InstallLocation
  Push "$0"
  Call StellaflixExistingInstallPathCanBeAdopted
  Pop $1
  ${If} $1 == "1"
    Push "$0"
    Call StellaflixNormalizeInstallDir
    Pop $INSTDIR
    Push "1"
    Return
  ${EndIf}

  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" InstallLocation
  Push "$0"
  Call StellaflixExistingInstallPathCanBeAdopted
  Pop $1
  ${If} $1 == "1"
    Push "$0"
    Call StellaflixNormalizeInstallDir
    Pop $INSTDIR
    Push "1"
    Return
  ${EndIf}

  ReadRegStr $0 HKLM "Software\${APP_GUID}" InstallLocation
  Push "$0"
  Call StellaflixExistingInstallPathCanBeAdopted
  Pop $1
  ${If} $1 == "1"
    Push "$0"
    Call StellaflixNormalizeInstallDir
    Pop $INSTDIR
    Push "1"
    Return
  ${EndIf}

  ReadRegStr $0 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" InstallLocation
  Push "$0"
  Call StellaflixExistingInstallPathCanBeAdopted
  Pop $1
  ${If} $1 == "1"
    Push "$0"
    Call StellaflixNormalizeInstallDir
    Pop $INSTDIR
    Push "1"
    Return
  ${EndIf}

  Push "0"
FunctionEnd

Function StellaflixRegisteredInstallDirCanBeAdopted
  Exch $0
  StrCpy $1 "0"

  ${If} $0 == ""
    Goto done
  ${EndIf}

  Push "$0"
  Call StellaflixNormalizeInstallDir
  Pop $2

  ReadRegStr $3 HKCU "Software\${APP_GUID}" InstallLocation
  Push "$3"
  Call StellaflixExistingInstallPathCanBeAdopted
  Pop $4
  ${If} $4 == "1"
    Push "$3"
    Call StellaflixNormalizeInstallDir
    Pop $5
    ${If} $5 == $2
      StrCpy $1 "1"
      Goto done
    ${EndIf}
  ${EndIf}

  ReadRegStr $3 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" InstallLocation
  Push "$3"
  Call StellaflixExistingInstallPathCanBeAdopted
  Pop $4
  ${If} $4 == "1"
    Push "$3"
    Call StellaflixNormalizeInstallDir
    Pop $5
    ${If} $5 == $2
      StrCpy $1 "1"
      Goto done
    ${EndIf}
  ${EndIf}

  ReadRegStr $3 HKLM "Software\${APP_GUID}" InstallLocation
  Push "$3"
  Call StellaflixExistingInstallPathCanBeAdopted
  Pop $4
  ${If} $4 == "1"
    Push "$3"
    Call StellaflixNormalizeInstallDir
    Pop $5
    ${If} $5 == $2
      StrCpy $1 "1"
      Goto done
    ${EndIf}
  ${EndIf}

  ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" InstallLocation
  Push "$3"
  Call StellaflixExistingInstallPathCanBeAdopted
  Pop $4
  ${If} $4 == "1"
    Push "$3"
    Call StellaflixNormalizeInstallDir
    Pop $5
    ${If} $5 == $2
      StrCpy $1 "1"
      Goto done
    ${EndIf}
  ${EndIf}

  done:
    StrCpy $0 "$1"
    Exch $0
FunctionEnd

Function StellaflixInstallDirIsEmpty
  Exch $0
  FindFirst $1 $2 "$0\*.*"
  StrCpy $3 "1"

  loop:
    StrCmp $2 "" done
    StrCmp $2 "." next
    StrCmp $2 ".." next
    StrCpy $3 "0"
    Goto done

  next:
    FindNext $1 $2
    Goto loop

  done:
    FindClose $1
    StrCpy $0 "$3"
    Exch $0
FunctionEnd

Function StellaflixOldInstallPathNeedsQuarantine
  Exch $0
  StrCpy $1 "0"

  ${If} $0 == ""
    Goto done
  ${EndIf}

  Push "$0"
  Call StellaflixTrimInstallDir
  Pop $2
  Push "$2"
  Call StellaflixNormalizeInstallDir
  Pop $3

  ${If} $2 != $3
    StrCpy $1 "1"
    Goto done
  ${EndIf}

  IfFileExists "$2\${STELLAFLIX_INSTALL_MARKER}" done 0
  Push "$2"
  Call StellaflixExistingInstallPathCanBeAdopted
  Pop $4
  ${If} $4 == "1"
    Goto done
  ${EndIf}

  StrCpy $1 "1"

  done:
    StrCpy $0 "$1"
    Exch $0
FunctionEnd

Function StellaflixDisableUnsafeOldUninstallers
  StrCpy $2 "0"

  ReadRegStr $0 HKCU "Software\${APP_GUID}" InstallLocation
  Push "$0"
  Call StellaflixDeleteLegacyUninstallerFileIfMissingMarker
  Push "$0"
  Call StellaflixOldInstallPathNeedsQuarantine
  Pop $1
  ${If} $1 == "1"
    DetailPrint "Skip unsafe legacy Stellaflix uninstaller: $0"
    StrCpy $2 "1"
  ${EndIf}

  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" InstallLocation
  Push "$0"
  Call StellaflixDeleteLegacyUninstallerFileIfMissingMarker
  Push "$0"
  Call StellaflixOldInstallPathNeedsQuarantine
  Pop $1
  ${If} $1 == "1"
    DetailPrint "Skip unsafe legacy Stellaflix uninstaller: $0"
    StrCpy $2 "1"
  ${EndIf}

  ${If} $2 == "1"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
    DeleteRegKey HKCU "Software\${APP_GUID}"
  ${EndIf}

  StrCpy $2 "0"

  ReadRegStr $0 HKLM "Software\${APP_GUID}" InstallLocation
  Push "$0"
  Call StellaflixDeleteLegacyUninstallerFileIfMissingMarker
  Push "$0"
  Call StellaflixOldInstallPathNeedsQuarantine
  Pop $1
  ${If} $1 == "1"
    DetailPrint "Skip unsafe legacy Stellaflix uninstaller: $0"
    StrCpy $2 "1"
  ${EndIf}

  ReadRegStr $0 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" InstallLocation
  Push "$0"
  Call StellaflixDeleteLegacyUninstallerFileIfMissingMarker
  Push "$0"
  Call StellaflixOldInstallPathNeedsQuarantine
  Pop $1
  ${If} $1 == "1"
    DetailPrint "Skip unsafe legacy Stellaflix uninstaller: $0"
    StrCpy $2 "1"
  ${EndIf}

  ${If} $2 == "1"
    DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
    DeleteRegKey HKLM "Software\${APP_GUID}"
  ${EndIf}
FunctionEnd

Function StellaflixDeleteLegacyUninstallerFileIfMissingMarker
  Pop $0
  ${If} $0 != ""
    Push "$0"
    Call StellaflixTrimInstallDir
    Pop $1
    ${If} $1 != ""
      IfFileExists "$1\${STELLAFLIX_INSTALL_MARKER}" done 0
      DetailPrint "Remove legacy Stellaflix uninstaller file: $1"
      Delete "$1\Uninstall ${PRODUCT_FILENAME}.exe"
    ${EndIf}
  ${EndIf}

  done:
FunctionEnd

Function StellaflixValidateInstallDir
  ${If} $StellaflixExplicitInstallDirFlag == "1"
    ; 显式 /D= 即最终目录：跳过规范化、\Stellaflix 后缀与 C 盘推荐护栏，
    ; 只保留下方的目录可用性（专属/空目录）安全守卫。
    Goto pathChecks
  ${EndIf}

  Push "$INSTDIR"
  Call StellaflixNormalizeInstallDir
  Pop $INSTDIR

  Push "$INSTDIR"
  Call StellaflixRegisteredInstallDirCanBeAdopted
  Pop $3

  Push "$INSTDIR"
  Call StellaflixExistingInstallPathCanBeAdopted
  Pop $4

  StrCpy $0 "$INSTDIR" 1 0
  StrCpy $1 "$INSTDIR" 1 1
  ${If} $1 == ":"
    ${If} $0 == "C"
    ${OrIf} $0 == "c"
      Call StellaflixHasPreferredInstallDrive
      Pop $2
      ${If} $2 == "1"
      ${AndIf} $3 != "1"
      ${AndIf} $4 != "1"
        MessageBox MB_ICONSTOP|MB_OK "检测到这台电脑还有 D-Z 盘，Stellaflix 不安装到 C 盘。请改选 D 盘或其它非 C 盘的 Stellaflix 文件夹。$\r$\n$\r$\n如果电脑只有 C 盘，安装器会自动放行 C:\Stellaflix。"
        Abort
      ${EndIf}
    ${EndIf}
  ${EndIf}

  StrLen $0 "$INSTDIR"
  StrLen $2 "${STELLAFLIX_INSTALL_DIR_NAME}"
  IntOp $2 $2 + 1
  StrCpy $1 "$INSTDIR" $2 -$2
  ${If} $0 < $2
  ${OrIf} $1 != "\${STELLAFLIX_INSTALL_DIR_NAME}"
  ${AndIf} $1 != "\${STELLAFLIX_INSTALL_DIR_NAME_LOWER}"
    MessageBox MB_ICONSTOP|MB_OK "安装目录必须是独立的 Stellaflix 文件夹。请选择一个上级目录，安装器会自动创建 Stellaflix 子文件夹。"
    Abort
  ${EndIf}

  pathChecks:
  IfFileExists "$INSTDIR\*.*" 0 valid

  Push "$INSTDIR"
  Call StellaflixInstallDirLooksOwned
  Pop $0
  ${If} $0 == "1"
    Goto valid
  ${EndIf}

  ${If} $3 == "1"
    Goto valid
  ${EndIf}

  ${If} $4 == "1"
    Goto valid
  ${EndIf}

  Push "$INSTDIR"
  Call StellaflixInstallDirIsEmpty
  Pop $0
  ${If} $0 == "1"
    Goto valid
  ${EndIf}

  MessageBox MB_ICONSTOP|MB_OK "为避免卸载时误删其它文件，Stellaflix 不能安装到已有文件的非专属目录。请新建或选择一个空的 Stellaflix 文件夹。$\r$\n$\r$\n当前路径：$INSTDIR"
  Abort

  valid:
FunctionEnd
Function StellaflixWelcomeShow
  Call StellaflixUsePreferredInstallDir

  nsDialogs::Create 1018
  Pop $StellaflixWelcomePage
  ${If} $StellaflixWelcomePage == error
    Abort
  ${EndIf}

  SetCtlColors $StellaflixWelcomePage "111217" "FFFFFF"
  CreateFont $StellaflixHeroFont "Microsoft YaHei UI" 24 700
  CreateFont $StellaflixTitleFont "Microsoft YaHei UI" 11 700
  CreateFont $StellaflixBodyFont "Microsoft YaHei UI" 9 400
  CreateFont $StellaflixSmallFont "Microsoft YaHei UI" 8 400

  ${NSD_CreateLabel} 22u 20u 120u 10u "${STELLAFLIX_INSTALL_BRAND}"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $StellaflixSmallFont 1
  SetCtlColors $0 "3257F7" "FFFFFF"

  ${NSD_CreateLabel} 22u 42u 226u 30u "${STELLAFLIX_INSTALL_TITLE}"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $StellaflixHeroFont 1
  SetCtlColors $0 "111217" "FFFFFF"

  ${NSD_CreateLabel} 22u 78u 36u 2u ""
  Pop $0
  SetCtlColors $0 "" "3257F7"

  ${NSD_CreateLabel} 22u 96u 238u 24u "为这台电脑安装 ${PRODUCT_NAME}。默认安装到 D:\${STELLAFLIX_INSTALL_DIR_NAME}，下一步可以自由选择其它位置。"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $StellaflixBodyFont 1
  SetCtlColors $0 "4B5263" "FFFFFF"

  ${NSD_CreateLabel} 22u 130u 238u 12u "默认位置：$INSTDIR"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $StellaflixTitleFont 1
  SetCtlColors $0 "3257F7" "FFFFFF"

  !ifdef STELLAFLIX_INTERNAL_BETA
    ${NSD_CreateLabel} 22u 150u 238u 28u "${STELLAFLIX_INSTALL_NOTICE}"
    Pop $0
    SendMessage $0 ${WM_SETFONT} $StellaflixSmallFont 1
    SetCtlColors $0 "B42318" "FFFFFF"
  !endif

  nsDialogs::Show
FunctionEnd

Function StellaflixDirectoryBrowse
  nsDialogs::SelectFolderDialog "选择 ${PRODUCT_NAME} 安装文件夹" "$INSTDIR"
  Pop $0
  ${If} $0 != error
  ${AndIf} $0 != ""
    Push "$0"
    Call StellaflixNormalizeInstallDir
    Pop $0
    StrCpy $INSTDIR "$0"
    SendMessage $StellaflixDirectoryInput ${WM_SETTEXT} 0 "STR:$INSTDIR"
  ${EndIf}
FunctionEnd

Function StellaflixDirectoryShow
  Call StellaflixUsePreferredInstallDir

  nsDialogs::Create 1018
  Pop $StellaflixDirectoryPage
  ${If} $StellaflixDirectoryPage == error
    Abort
  ${EndIf}

  SetCtlColors $StellaflixDirectoryPage "111217" "FFFFFF"
  CreateFont $StellaflixTitleFont "Microsoft YaHei UI" 15 700
  CreateFont $StellaflixBodyFont "Microsoft YaHei UI" 9 400
  CreateFont $StellaflixSmallFont "Microsoft YaHei UI" 8 500

  ${NSD_CreateLabel} 22u 12u 238u 20u "选择安装位置"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $StellaflixTitleFont 1
  SetCtlColors $0 "111217" "FFFFFF"

  ${NSD_CreateLabel} 22u 40u 238u 24u "你可以使用默认路径，也可以选择其它磁盘或文件夹。安装器会自动创建缺失的目录。"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $StellaflixBodyFont 1
  SetCtlColors $0 "4B5263" "FFFFFF"

  ${NSD_CreateLabel} 22u 76u 238u 10u "安装目录"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $StellaflixSmallFont 1
  SetCtlColors $0 "3257F7" "FFFFFF"

  ${NSD_CreateText} 22u 94u 178u 15u "$INSTDIR"
  Pop $StellaflixDirectoryInput
  SendMessage $StellaflixDirectoryInput ${WM_SETFONT} $StellaflixBodyFont 1
  SetCtlColors $StellaflixDirectoryInput "111217" "FFFFFF"

  ${NSD_CreateBrowseButton} 210u 93u 50u 17u "浏览..."
  Pop $0
  SendMessage $0 ${WM_SETFONT} $StellaflixSmallFont 1
  ${NSD_OnClick} $0 StellaflixDirectoryBrowse

  ${NSD_CreateLabel} 22u 122u 238u 12u "默认推荐：D:\${STELLAFLIX_INSTALL_DIR_NAME}；选盘符会自动建文件夹。"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $StellaflixSmallFont 1
  SetCtlColors $0 "6B7280" "FFFFFF"

  nsDialogs::Show
FunctionEnd

Function StellaflixDirectoryLeave
  ${If} $StellaflixExplicitInstallDirFlag == "1"
    ; 显式 /D= 已定为最终目录（customInit 中完成解析与 Trim），目录页不再改写。
    Return
  ${EndIf}
  ${NSD_GetText} $StellaflixDirectoryInput $0
  ${If} $0 == ""
    MessageBox MB_ICONEXCLAMATION|MB_OK "请选择安装文件夹。"
    Abort
  ${EndIf}
  Push "$0"
  Call StellaflixNormalizeInstallDir
  Pop $0
  StrCpy $INSTDIR "$0"
  SendMessage $StellaflixDirectoryInput ${WM_SETTEXT} 0 "STR:$INSTDIR"
  Call StellaflixValidateInstallDir
FunctionEnd
!endif

!ifdef BUILD_UNINSTALLER
!macro customUnInit
  Call un.StellaflixValidateUninstallDir
!macroend

Function un.StellaflixInstallDirLooksOwned
  Exch $0
  StrCpy $1 "0"

  IfFileExists "$0\${STELLAFLIX_INSTALL_MARKER}" 0 +2
    StrCpy $1 "1"

  StrCpy $0 "$1"
  Exch $0
FunctionEnd

Function un.StellaflixNormalizeInstallDir
  Exch $0
  Push "$0"
  Call un.StellaflixTrimInstallDir
  Pop $0
  StrLen $4 "${STELLAFLIX_INSTALL_DIR_NAME}"
  StrLen $1 "$0"
  ${If} $1 == 2
    StrCpy $2 "$0" 1 1
    ${If} $2 == ":"
      StrCpy $0 "$0\${STELLAFLIX_INSTALL_DIR_NAME}"
    ${EndIf}
  ${ElseIf} $1 == 3
    StrCpy $2 "$0" 1 1
    StrCpy $3 "$0" 1 2
    ${If} $2 == ":"
    ${AndIf} $3 == "\"
      StrCpy $0 "$0${STELLAFLIX_INSTALL_DIR_NAME}"
    ${EndIf}
  ${EndIf}

  StrLen $1 "$0"
  IntOp $5 $4 + 1
  StrCpy $2 "$0" $5 -$5
  ${If} $1 < $5
  ${OrIf} $2 != "\${STELLAFLIX_INSTALL_DIR_NAME}"
  ${AndIf} $2 != "\${STELLAFLIX_INSTALL_DIR_NAME_LOWER}"
    StrCpy $0 "$0\${STELLAFLIX_INSTALL_DIR_NAME}"
  ${EndIf}
  Exch $0
FunctionEnd

Function un.StellaflixTrimInstallDir
  Exch $0

  trim:
    StrLen $1 "$0"
    ${If} $1 > 3
      StrCpy $2 "$0" 1 -1
      ${If} $2 == "\"
        StrCpy $0 "$0" -1
        Goto trim
      ${EndIf}
    ${EndIf}

  Exch $0
FunctionEnd

Function un.StellaflixValidateUninstallDir
  Push "$INSTDIR"
  Call un.StellaflixTrimInstallDir
  Pop $0
  Push "$0"
  Call un.StellaflixNormalizeInstallDir
  Pop $1
  ${If} $0 != $1
    MessageBox MB_OK|MB_ICONSTOP "当前卸载路径不是 Stellaflix 专属目录，已阻止卸载以避免误删其它文件。$\r$\n$\r$\n当前路径：$INSTDIR$\r$\n安全路径应为：$0"
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $INSTDIR "$0"

  Push "$INSTDIR"
  Call un.StellaflixInstallDirLooksOwned
  Pop $0
  ${If} $0 != "1"
    MessageBox MB_OK|MB_ICONSTOP "无法确认当前目录属于 Stellaflix，已阻止卸载以避免误删其它文件。$\r$\n$\r$\n当前路径：$INSTDIR"
    SetErrorLevel 2
    Quit
  ${EndIf}
FunctionEnd

Function un.StellaflixRemoveInstalledFiles
  SetOutPath $TEMP

  Delete "$INSTDIR\${PRODUCT_FILENAME}.exe"
  Delete "$INSTDIR\Uninstall ${PRODUCT_FILENAME}.exe"
  Delete "$INSTDIR\uninstallerIcon.ico"

  Delete "$INSTDIR\chrome_100_percent.pak"
  Delete "$INSTDIR\chrome_200_percent.pak"
  Delete "$INSTDIR\d3dcompiler_47.dll"
  Delete "$INSTDIR\dxcompiler.dll"
  Delete "$INSTDIR\dxil.dll"
  Delete "$INSTDIR\ffmpeg.dll"
  Delete "$INSTDIR\icudtl.dat"
  Delete "$INSTDIR\libEGL.dll"
  Delete "$INSTDIR\libGLESv2.dll"
  Delete "$INSTDIR\LICENSE.electron.txt"
  Delete "$INSTDIR\LICENSES.chromium.html"
  Delete "$INSTDIR\resources.pak"
  Delete "$INSTDIR\snapshot_blob.bin"
  Delete "$INSTDIR\v8_context_snapshot.bin"
  Delete "$INSTDIR\vk_swiftshader.dll"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\vulkan-1.dll"

  RMDir "$INSTDIR\locales"
  RMDir "$INSTDIR\resources"
  RMDir "$INSTDIR\swiftshader"

  RMDir "$INSTDIR"
FunctionEnd
!endif
