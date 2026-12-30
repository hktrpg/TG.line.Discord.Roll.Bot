@echo off
setlocal
node "%~dp0scripts\env-console" %*
exit /b %errorlevel%
