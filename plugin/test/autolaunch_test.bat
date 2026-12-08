@echo off
rem Compile et lance le test du lancement automatique (plugin\autolaunch.h) ; Visual Studio trouve comme build.bat
setlocal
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
rem Windows SDK : comme build.bat, copie locale %LOCALAPPDATA%\RoadDeck\winsdk si Visual Studio n'en trouve pas
if "%WindowsSdkDir%"=="" (
  set "KIT=%LOCALAPPDATA%\RoadDeck\winsdk\Windows Kits\10"
  set SDKVER=10.0.26100.0
)
if "%WindowsSdkDir%"=="" (
  set "INCLUDE=%INCLUDE%;%KIT%\Include\%SDKVER%\ucrt;%KIT%\Include\%SDKVER%\um;%KIT%\Include\%SDKVER%\shared"
  set "LIB=%LIB%;%KIT%\Lib\%SDKVER%\ucrt\x64;%KIT%\Lib\%SDKVER%\um\x64"
)
cd /d "%~dp0"
if not exist ..\build mkdir ..\build
cl /nologo /O2 /MT /EHsc /std:c++17 /W3 autolaunch_test.cpp /Fo:..\build\ /Fe:..\build\autolaunch_test.exe || exit /b 1
..\build\autolaunch_test.exe
endlocal & exit /b %errorlevel%
