@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动「不想到一起就无法走出的房间」...
node server/index.js
pause
