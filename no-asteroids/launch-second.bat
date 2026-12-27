@echo off
setlocal
cd /d "%~dp0"
set "NA_MULTI_INSTANCE=1"
set "NA_USER_DATA=%~dp0.test-profile-2"
start "" "No Asteroids.exe"
