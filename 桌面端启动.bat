@echo off
chcp 65001 >nul
title CET-4 Reader (desktop)
cd /d "%~dp0desktop"

python -c "import pymupdf" 2>nul
if errorlevel 1 (
  echo [1/2] installing pymupdf ...
  python -m pip install --quiet pymupdf
  python -c "import pymupdf" 2>nul
  if errorlevel 1 (
    echo.
    echo   pymupdf install failed. Run manually:  python -m pip install pymupdf
    pause
    exit /b 1
  )
)

echo [2/2] starting local server and opening window ...
start "" pythonw "%~dp0desktop\server.py"
exit /b 0
