@echo off
rem RoadDeck Screen : compile la DLL (Release x64) et les outils de test, avec Visual Studio (cl.exe).
rem Meme outillage que plugin\build.bat (Windows SDK local en secours).
setlocal
rem Visual Studio : VCVARS si defini, sinon la derniere installation avec les outils C++ (vswhere)
if defined VCVARS goto vcvars_ok
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if not exist "%VSWHERE%" goto vcvars_absent
for /f "usebackq tokens=*" %%i in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VSDIR=%%i"
if not defined VSDIR goto vcvars_absent
set "VCVARS=%VSDIR%\VC\Auxiliary\Build\vcvars64.bat"
:vcvars_ok
if exist "%VCVARS%" goto vcvars_trouve
:vcvars_absent
echo Visual Studio (outils C++ x64) introuvable : installez "Developpement Desktop en C++" ou definissez VCVARS.
exit /b 1
:vcvars_trouve
call "%VCVARS%" >nul 2>nul
if "%WindowsSdkDir%"=="" (
  set "KIT=%LOCALAPPDATA%\RoadDeck\winsdk\Windows Kits\10"
  set SDKVER=10.0.26100.0
)
if "%WindowsSdkDir%"=="" (
  if not exist "%KIT%\Include\%SDKVER%\um\windows.h" (
    echo Windows SDK introuvable. Installez-le via Visual Studio Installer.
    exit /b 1
  )
  set "INCLUDE=%INCLUDE%;%KIT%\Include\%SDKVER%\ucrt;%KIT%\Include\%SDKVER%\um;%KIT%\Include\%SDKVER%\shared"
  set "LIB=%LIB%;%KIT%\Lib\%SDKVER%\ucrt\x64;%KIT%\Lib\%SDKVER%\um\x64"
)
cd /d "%~dp0"
if not exist build mkdir build
set SDK=..\..\plugin\sdk\include
rem Police Inter de l'appli integree a la DLL (fontTools) ; a defaut, la DLL utilise Segoe UI
set FONTS=
python ..\tools\make_fonts.py build\inter_fonts.h && set "FONTS=/DRDS_INTER /I build"
if "%FONTS%"=="" echo Police Inter non generee : Segoe UI sera utilisee
cl /nologo /O2 /MT /EHsc /std:c++17 /W3 /LD /DNDEBUG /DWIN32 /D_WINDOWS /DUNICODE /D_UNICODE /I %SDK% %FONTS% ^
   roaddeck_screen.cpp /Fo:build\ /Fe:build\roaddeck_screen.dll ^
   /link /DEF:roaddeck_screen.def /MACHINE:X64
if errorlevel 1 (
  echo ECHEC de la compilation de la DLL
  exit /b 1
)
cl /nologo /O2 /MT /EHsc /std:c++17 /W3 /DUNICODE /D_UNICODE test\hooktest.cpp /Fo:build\ /Fe:build\hooktest.exe /link d3d11.lib windowscodecs.lib ole32.lib user32.lib
if errorlevel 1 (
  echo ECHEC de la compilation de hooktest
  exit /b 1
)
echo OK : build\roaddeck_screen.dll, build\hooktest.exe
endlocal
