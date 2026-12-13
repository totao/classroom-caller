@echo off
chcp 65001 >nul
setlocal
set SERVER=%CALLER_SERVER%
set KEY=%CALLER_KEY%
set SC=%CALLER_SHARECODE%

if "%SERVER%"=="" set SERVER=http://127.0.0.1:8080
if "%KEY%"=="" (
  echo [错误] 未配置设备密钥,请先运行 install-panel.bat 完成绑定
  pause
  exit /b 1
)

set PROFILE=%~dp0profile
if not exist "%PROFILE%" mkdir "%PROFILE%"

rem 默认使用系统自带 Edge;未安装 Edge 时才回退 Chrome
set "BROWSER="
for %%P in ("%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe") do if not defined BROWSER if exist %%P set "BROWSER=%%~P"

if not defined BROWSER (
  echo [错误] 未找到 Edge 或 Chrome,请先安装 Edge
  pause
  exit /b 1
)

set "URL=%SERVER%/panel.html?key=%KEY%"
if not "%SC%"=="" set "URL=%URL%&sharecode=%SC%"

start "" "%BROWSER%" --kiosk --autoplay-policy=no-user-gesture-required --user-data-dir="%PROFILE%" --no-first-run --disable-features=Translate,msEdgeIdentityFeature "%URL%"
