@echo off
setlocal
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>nul
if "%WindowsSdkDir%"=="" (
  set "KIT=%LOCALAPPDATA%\RoadDeck\winsdk\Windows Kits\10"
  set SDKVER=10.0.26100.0
)
if "%WindowsSdkDir%"=="" (
  set "INCLUDE=%INCLUDE%;%KIT%\Include\%SDKVER%\ucrt;%KIT%\Include\%SDKVER%\um;%KIT%\Include\%SDKVER%\shared"
  set "LIB=%LIB%;%KIT%\Lib\%SDKVER%\ucrt\x64;%KIT%\Lib\%SDKVER%\um\x64"
)
cd /d "%~dp0"
cl /nologo /O2 /MT /EHsc /std:c++17 /I ..\sdk\include fake_game.cpp /Fo:..\build\ /Fe:..\build\fake_game.exe || exit /b 1
dumpbin /exports ..\build\roaddeck_telemetry.dll | findstr scs_
