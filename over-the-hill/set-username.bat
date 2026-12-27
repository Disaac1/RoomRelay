@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

set "INI=%~dp0over the hill_Data\Plugins\x86_64\steam_settings\configs.user.ini"

if not exist "%INI%" (
  echo [ERROR] Could not find:
  echo   %INI%
  echo Place this script in the "Overthehill" game folder and run it again.
  pause
  exit /b 1
)

if not "%~1"=="" (
  set "NEW_NAME=%~1"
) else (
  for /f "usebackq delims=" %%C in (`powershell -NoProfile -Command "$m = Select-String -LiteralPath '%INI%' -Pattern '^account_name=(.*)$' | Select-Object -First 1; if ($m) { $m.Matches[0].Groups[1].Value }"`) do set "CUR_NAME=%%C"
  echo Current username: !CUR_NAME!
  echo.
  set /p "NEW_NAME=Enter new username: "
)

if "!NEW_NAME!"=="" (
  echo [ERROR] Username cannot be empty.
  pause
  exit /b 1
)

powershell -NoProfile -Command ^
  "$path = '%INI%';" ^
  "$name = $env:NEW_NAME;" ^
  "$lines = Get-Content -LiteralPath $path;" ^
  "$found = $false;" ^
  "$out = foreach ($line in $lines) {" ^
  "  if ($line -match '^account_name=') { $found = $true; 'account_name=' + $name } else { $line }" ^
  "};" ^
  "if (-not $found) { $out += 'account_name=' + $name };" ^
  "[System.IO.File]::WriteAllLines($path, [string[]]$out, [System.Text.UTF8Encoding]::new($false));"

if errorlevel 1 (
  echo [ERROR] Failed to update configs.user.ini.
  pause
  exit /b 1
)

echo.
echo [OK] Username updated to: !NEW_NAME!
echo Restart "over the hill" for the change to take effect.
echo.
pause
