@echo off
setlocal
set PYTHONUTF8=1
cd /d "%~dp0"
set PY=python
where python >nul 2>nul || set PY=py -3
%PY% --version
if errorlevel 1 (
  echo Python was not found. Install Python 3.9+ from https://www.python.org/downloads/
  echo and check "Add python.exe to PATH" during setup.
  pause
  exit /b 1
)
%PY% -m pip install --upgrade finance-datareader
echo.
echo Done. Now run run_scan.bat
pause
