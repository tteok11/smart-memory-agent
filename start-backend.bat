@echo off
rem ============================================================
rem  Start backend (FastAPI) for Smart Memory Agent on port 8000
rem  Double-click this file, or run it from the project root.
rem ============================================================
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
  echo [ERROR] Python venv not found: .venv\Scripts\python.exe
  echo.
  echo Create it first ^(Python 3.10-3.12 required, 3.12 recommended^):
  echo     py -3.12 -m venv .venv
  echo     .venv\Scripts\python.exe -m pip install -r requirements.txt
  echo.
  pause
  exit /b 1
)

echo Starting backend on http://localhost:8000 ...
echo Health check: http://localhost:8000/api/health
echo Press Ctrl+C to stop.
echo.

".venv\Scripts\python.exe" -u server.py
pause
