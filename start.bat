@echo off
rem Launch the fluid sandbox on http://localhost:8181/
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (
  python serve.py %*
  goto :eof
)
where py >nul 2>nul
if %errorlevel%==0 (
  py serve.py %*
  goto :eof
)
where node >nul 2>nul
if %errorlevel%==0 (
  echo Python not found - falling back to npx.
  start "" http://localhost:8181/
  npx --yes http-server -p 8181 -c-1 .
  goto :eof
)
echo Neither Python nor Node was found on PATH. Install either one, or open
echo index.html directly in Chrome or Edge.
pause
