@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo [错误] 未找到 node,请先安装 Node.js 18+ & pause & exit /b 1)

if "%PORT%"=="" set PORT=8080
if "%BREAKS%"=="" set BREAKS=09:30-09:40;10:30-10:40;14:20-14:30;15:20-15:30
if "%SHOW_TIMEOUT_MS%"=="" set SHOW_TIMEOUT_MS=90000
if "%RETRY_GAP_MS%"=="" set RETRY_GAP_MS=300000
if "%MAX_RETRY%"=="" set MAX_RETRY=3

echo 课间时段: %BREAKS%
node server.js
pause
