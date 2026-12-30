@echo off
setlocal
if not defined GCA_DATA_DIR set "GCA_DATA_DIR=%LOCALAPPDATA%\GPTClientAssistant\data"
set "GCA_NODE=%~dp0..\..\..\runtime\node-v26.15.1-win-x64\node.exe"
if not exist "%GCA_NODE%" set "GCA_NODE="
if not defined GCA_NODE for %%N in (node.exe) do if not defined GCA_NODE set "GCA_NODE=%%~$PATH:N"
if not defined GCA_NODE if defined NVM_SYMLINK if exist "%NVM_SYMLINK%\node.exe" set "GCA_NODE=%NVM_SYMLINK%\node.exe"
if not defined GCA_NODE if defined NVM_HOME if exist "%NVM_HOME%\node.exe" set "GCA_NODE=%NVM_HOME%\node.exe"
if not defined GCA_NODE if exist "%ProgramFiles%\nodejs\node.exe" set "GCA_NODE=%ProgramFiles%\nodejs\node.exe"
if not defined GCA_NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "GCA_NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined GCA_NODE if exist "%APPDATA%\nvm\node.exe" set "GCA_NODE=%APPDATA%\nvm\node.exe"
if not defined GCA_NODE if exist "%LOCALAPPDATA%\Volta\bin\node.exe" set "GCA_NODE=%LOCALAPPDATA%\Volta\bin\node.exe"
if not defined GCA_NODE if exist "%ProgramData%\chocolatey\bin\node.exe" set "GCA_NODE=%ProgramData%\chocolatey\bin\node.exe"
if not defined GCA_NODE if exist "%USERPROFILE%\scoop\apps\nodejs\current\node.exe" set "GCA_NODE=%USERPROFILE%\scoop\apps\nodejs\current\node.exe"
if not defined GCA_NODE (
  echo GPT Client Assistant cannot find its installed Node.js runtime. Run the one-click installer or install Node.js 20+. 1>&2
  exit /b 2
)
for /f "tokens=1 delims=" %%V in ('"%GCA_NODE%" --version 2^>nul') do set "GCA_NODE_VERSION=%%V"
if not defined GCA_NODE_VERSION (
  echo GPT Client Assistant could not read the Node.js version. 1>&2
  exit /b 2
)
set "GCA_NODE_MAJOR=%GCA_NODE_VERSION:~1%"
for /f "tokens=1 delims=." %%M in ("%GCA_NODE_MAJOR%") do set "GCA_NODE_MAJOR=%%M"
if "%GCA_NODE_MAJOR%"=="" (
  echo GPT Client Assistant found an invalid Node.js version. 1>&2
  exit /b 2
)
if %GCA_NODE_MAJOR% LSS 20 (
  echo GPT Client Assistant requires Node.js 20 or later. 1>&2
  exit /b 2
)
"%GCA_NODE%" "%~dp0..\..\server.mjs"
exit /b %ERRORLEVEL%
