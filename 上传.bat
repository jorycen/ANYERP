@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
node "%~dp0scripts\upload-github.cjs" %*
set "uploadResult=%errorlevel%"
if "%~1"=="" pause
exit /b %uploadResult%
