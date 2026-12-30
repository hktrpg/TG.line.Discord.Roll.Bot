@echo off
setlocal
node "%~dp0index.js" %*
exit /b %errorlevel%
