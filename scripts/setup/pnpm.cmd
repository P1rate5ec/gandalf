@echo off
rem Runs pnpm with the Node.js and pnpm that setup.ps1 put under var\ (when it did):
rem   scripts\setup\pnpm.cmd testdrive --no-voice
setlocal
set "ROOT=%~dp0..\.."
cd /d "%ROOT%"
set "PATH=%CD%\var\node;%CD%\var\bin;%CD%\var\tools\node_modules\.bin;%PATH%"
set COREPACK_ENABLE_DOWNLOAD_PROMPT=0
pnpm %*
