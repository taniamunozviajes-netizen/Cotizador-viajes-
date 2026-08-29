@echo off
REM Doble clic para levantar los sidecars (itamx 8790 + gflights 8791).
REM Llama al .ps1 saltando la ExecutionPolicy, sin cerrar la ventana al terminar.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-sidecars.ps1"
echo.
pause
