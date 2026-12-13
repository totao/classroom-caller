@echo off
chcp 65001 >nul
setlocal
title 班级呼叫器 - 一体机 Kiosk 启动器

rem ===== 现场只需改这三行 =================================
set "SERVER=https://your-app.app.workbuddy.host"
set "KEY=YOUR_DEVICE_KEY"
set "SC=YOUR_SHARECODE"
rem ========================================================

set "PROFILE=D:\CallerPanel\profile"
if not exist "%PROFILE%" mkdir "%PROFILE%" 2>nul

rem 不要用 #key= 形式:实测含 # 的链接在部分 Windows / 聊天客户端里会被改写,
rem 导致 ?sharecode= 段丢失 -> 页面能打开,但页面里的 API 请求全部 403。
rem 统一用纯查询串;v 取随机数,每次启动强制拉最新页面(改了前端也不用清缓存)。
set "CACHEBUST=%RANDOM%%RANDOM%"
set "URL=%SERVER%/panel.html?key=%KEY%&sharecode=%SC%&v=%CACHEBUST%"
set "PROBE=%SERVER%/panel.html?sharecode=%SC%"

rem ---- 云端沙箱冷启动会短暂返回 502,先探测到 200 再启动浏览器 ----
set /a TRIES=0
:probe
set /a TRIES+=1
powershell -NoProfile -Command "try{$r=[Net.HttpWebRequest]::Create('%PROBE%');$r.Timeout=5000;$x=$r.GetResponse();if([int]$x.StatusCode -eq 200){exit 0};exit 1}catch{exit 1}" >nul 2>&1
if not errorlevel 1 goto ready
if %TRIES% LSS 10 (
  ping -n 4 127.0.0.1 >nul 2>&1
  goto probe
)
echo [警告] 服务器 30 秒内未就绪,仍尝试启动浏览器

:ready
rem ---- 默认使用系统自带 Edge,没有装 Edge 才回退 Chrome ----
set "BROWSER="
for %%P in ("%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe") do if not defined BROWSER if exist %%P set "BROWSER=%%~P"

if not defined BROWSER (
  echo [错误] 未找到 Edge 或 Chrome,请先安装 Edge
  pause
  exit /b 1
)

echo [启动] %BROWSER%
start "" "%BROWSER%" --kiosk --no-first-run --no-default-browser-check --autoplay-policy=no-user-gesture-required --disable-features=Translate,msEdgeIdentityFeature --user-data-dir="%PROFILE%" "%URL%"
exit /b 0
