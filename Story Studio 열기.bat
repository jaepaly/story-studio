@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules (call npm install)
if not exist web\dist\index.html (call npm run build)
node bin\story-studio.mjs open %*
