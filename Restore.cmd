@echo off
cd /d "%~dp0"
node run.mjs restore
if errorlevel 1 pause
