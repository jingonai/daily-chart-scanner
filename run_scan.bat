@echo off
setlocal
set PYTHONUTF8=1
cd /d "%~dp0"
set PY=python
where python >nul 2>nul || set PY=py -3
%PY% scan.py
echo.
pause
