@echo off
rem ============================================================
rem  Start BOTH backend (:8000) and frontend (:3000)
rem  Double-click this file. Two windows will open - keep them.
rem  Closing a window stops that service.
rem ============================================================
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
  echo [ERROR] .venv not found. See the setup steps in 运行指南.md
  pause
  exit /b 1
)

echo Opening backend window ...
start "SmartMemoryAgent backend :8000" cmd /k ".venv\Scripts\python.exe -u server.py"
timeout /t 2 >nul

echo Opening frontend window ...
start "SmartMemoryAgent frontend :3000" cmd /k "cd /d frontend && npm run dev"

echo.
echo ==================================================
echo   Two windows are opening:
echo     backend   http://localhost:8000/docs
echo     frontend  http://localhost:3000
echo.
echo   The backend takes about 60-90 seconds to load
echo   its models. Wait until its window shows:
echo       Uvicorn running on http://0.0.0.0:8000
echo   then open http://localhost:3000
echo.
echo   Do NOT close the two black windows while using
echo   the app. Closing them stops the service.
echo ==================================================
echo.
timeout /t 10 >nul
start "" http://localhost:3000
