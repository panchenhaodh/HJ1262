@echo off
setlocal
cd /d "%~dp0"
set "LAB_PORT=8080"
set "LAB_DOCKER=0"
set "LAB_LAN_IP=127.0.0.1"
set "LAB_DB="
node -e "process.exit(Number(process.versions.node.split('.')[0])>=24?0:1)" >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 24 or newer.
  pause
  exit /b 1
)
node -e "fetch('http://127.0.0.1:8080/api/state',{signal:AbortSignal.timeout(1500)}).then(r=>r.json()).then(s=>process.exit(s.ports?.length===7&&Array.isArray(s.queue)?0:1)).catch(()=>process.exit(1))"
if not errorlevel 1 (
  echo HJ 1262 is running at http://127.0.0.1:8080/
  pause
  exit /b 0
)
node server.mjs
if errorlevel 1 pause
