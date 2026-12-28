@echo off
setlocal
cd /d "%~dp0"

if not exist "No Asteroids.exe" (
  echo [ERROR] Run this script from the No Asteroids game folder.
  pause
  exit /b 1
)

if exist "resources\app.asar" (
  if exist "resources\game.asar" (
    echo [ERROR] Both app.asar and game.asar exist. Check your resources folder.
    pause
    exit /b 1
  )
  echo Renaming resources\app.asar to resources\game.asar...
  ren "resources\app.asar" "game.asar" || exit /b 1
)

if exist "resources\app.asar.unpacked" (
  if not exist "resources\game.asar.unpacked" (
    echo Renaming resources\app.asar.unpacked to resources\game.asar.unpacked...
    ren "resources\app.asar.unpacked" "game.asar.unpacked" || exit /b 1
  )
)

echo.
echo [OK] Room Relay mod enabled!
echo Launch "No Asteroids.exe" normally to use room codes.
echo Run "uninstall.bat" to restore the original game.
echo.
pause
