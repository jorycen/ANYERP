@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\upload-github.ps1"
set "uploadResult=%errorlevel%"
pause
exit /b %uploadResult%
