@echo off
setlocal
cd /d "%~dp0"

if not exist "No Asteroids.exe" (
  echo [ERROR] Run this script from the No Asteroids game folder.
  pause
  exit /b 1
)

if exist "resources\game.asar" (
  if exist "resources\app.asar" (
    echo [ERROR] Both game.asar and app.asar exist. Check your resources folder.
    pause
    exit /b 1
  )
  echo Restoring resources\game.asar to resources\app.asar...
  ren "resources\game.asar" "app.asar" || exit /b 1
)

if exist "resources\game.asar.unpacked" (
  if not exist "resources\app.asar.unpacked" (
    echo Restoring resources\game.asar.unpacked to resources\app.asar.unpacked...
    ren "resources\game.asar.unpacked" "app.asar.unpacked" || exit /b 1
  )
)

if exist "room-relay.log" (
  del /q "room-relay.log"
)

echo.
echo [OK] Original game restored (Steam lobbies re-enabled).
echo Note: You can also delete "resources\app" and "room-relay.json" to fully remove the mod files.
echo.
pause
