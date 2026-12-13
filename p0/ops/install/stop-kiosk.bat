@echo off
chcp 65001 >nul
setlocal
title 班级呼叫器 - 退出一体机全屏

echo [退出] 正在结束本班一体机的 Edge 全屏窗口...

rem 只杀带独立 profile 的这个 kiosk 实例,不影响机器上其他 Edge 窗口
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedge.exe' -and $_.CommandLine -match 'CallerPanel' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'chrome.exe' -and $_.CommandLine -match 'CallerPanel' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

echo [完成] 已退出全屏。若窗口仍在,请用屏幕键盘按 Ctrl+Shift+Esc 打开任务管理器手动结束 msedge.exe。
echo        兜底命令(有键盘时): taskkill /F /IM msedge.exe /T
timeout /t 4 >nul
exit /b 0
