@echo off
rem Double-click on Windows: sets up the Gandalf local test drive (see setup.ps1).
rem It creates no login and asks for no key. Untested on a real Windows computer.
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
set STATUS=%ERRORLEVEL%
echo.
pause
exit /b %STATUS%
