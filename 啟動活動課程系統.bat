@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在啟動「校活通 · 學校活動課程報名與跟進系統」...
echo 啟動後將自動開啟瀏覽器：http://localhost:3080
echo （請勿關閉此視窗；如需停止服務，按 Ctrl+C 即可）
start "" http://localhost:3080
node server.js
pause
