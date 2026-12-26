@echo off
cd /d "%~dp0"
if not exist "%~dp0CodexLuma.exe" powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0build.ps1"
start "" "%~dp0CodexLuma.exe" --open
