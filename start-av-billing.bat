@echo off
title AV Advertising - Pricing Engine & Billing System
cd /d "%~dp0"
echo Starting AV Advertising Web Server (http://localhost:3000)...
start "AV Advertising Web Server" cmd /k "node server\index.js"
timeout /t 2 /nobreak >nul
echo Starting Windows D:\Printing Work Folder Monitoring Agent...
start "AV Advertising Folder Monitor" cmd /k "node agent\monitor.js"
echo Opening browser...
start http://localhost:3000
