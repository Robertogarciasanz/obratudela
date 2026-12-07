@echo off
echo ========================================
echo   Servidor Local - ObraTudela
echo ========================================
echo.
echo Iniciando servidor en http://localhost:8080
echo.
echo Presiona Ctrl+C para detener el servidor
echo ========================================
echo.

rem Este archivo vive en scripts, asi que sube a la carpeta de la web
cd /d "%~dp0.."
python -m http.server 8080

pause
