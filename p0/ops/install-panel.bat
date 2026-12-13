@echo off
chcp 65001 >nul
setlocal
title 班级呼叫器 - 一体机安装

set SERVER=%~1
set KEY=%~2
set SC=%~3
if "%SERVER%"=="" goto usage
if "%KEY%"=="" goto usage

echo.
echo ============================================
echo   服务器:  %SERVER%
echo   设备密钥: %KEY%
echo   分享码:  %SC%
echo ============================================
echo.

setx CALLER_SERVER "%SERVER%" >nul
setx CALLER_KEY "%KEY%" >nul
if not "%SC%"=="" setx CALLER_SHARECODE "%SC%" >nul
echo [完成] 配置已写入当前用户环境变量

schtasks /create /tn "CallerPanel" /tr "\"%~dp0panel-kiosk.bat\"" /sc onlogon /rl highest /f >nul 2>&1
if errorlevel 1 (
  echo [警告] 开机自启注册失败,请用管理员身份重新运行本脚本
) else (
  echo [完成] 已注册开机自启,计划任务名 CallerPanel
)

echo.
echo 提示: 一体机账户需设置为自动登录,开机后才会自动进入呼叫器
echo.

set CALLER_SERVER=%SERVER%
set CALLER_KEY=%KEY%
set CALLER_SHARECODE=%SC%
echo 正在启动一次预览...
start "" /min "%~dp0panel-kiosk.bat"
timeout /t 3 >nul
echo 完成。按任意键退出。
pause >nul
exit /b 0

:usage
echo.
echo 用法:
echo    install-panel.bat ^<服务器地址^> ^<设备密钥^> [分享码]
echo.
echo 内网示例:
echo    install-panel.bat http://10.10.1.10:8080 dcc062f8ea8761b4a185a15a08a0a574
echo 云端示例(必须带分享码,否则网关 403):
echo    install-panel.bat https://your-app.app.workbuddy.host YOUR_DEVICE_KEY YOUR_SHARECODE
echo.
echo 设备密钥获取方式:
echo    老师端登录后访问  /api/admin/links
echo    或查看服务器控制台输出的设备清单
echo.
pause
exit /b 1
