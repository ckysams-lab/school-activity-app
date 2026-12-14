@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动「校活通 · 学校活动课程报名与跟进系统」...
echo 启动后将自动打开浏览器：http://localhost:3080
echo （请勿关闭此窗口；如需停止服务，按 Ctrl+C 即可）
start "" http://localhost:3080
node server.js
pause
