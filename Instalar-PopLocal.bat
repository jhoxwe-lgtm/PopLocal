@echo off
setlocal EnableExtensions

title PopLocal - Instalador automatico

echo.
echo   PopLocal - Instalador automatico
echo   =================================
echo.

REM --- 0. Situaros en la carpeta del proyecto ---
cd /d "%~dp0"
if not exist "docker-compose.yml" (
    echo [ERROR] Ejecuta este archivo dentro de la carpeta del proyecto PopLocal.
    pause
    exit /b 1
)

REM --- 1. Comprobar Docker ---
where docker >nul 2>nul
if %errorlevel%==0 goto docker_detected

echo [1/3] Docker no esta instalado. Instalando Docker Desktop automaticamente...
echo       Puede aparecer una ventana de confirmacion: pulsa "Si".
echo.

where winget >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] winget no esta disponible en este Windows.
    echo         Instalalo manualmente desde:
    echo         https://www.docker.com/products/docker-desktop/
    echo         Y vuelve a ejecutar este instalador.
    pause
    exit /b 1
)

winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements
if %errorlevel% neq 0 (
    echo.
    echo [ERROR] No se pudo instalar Docker automaticamente.
    echo         Instalalo manualmente desde:
    echo         https://www.docker.com/products/docker-desktop/
    echo         Y vuelve a ejecutar este instalador.
    pause
    exit /b 1
)

echo.
echo [1/3] Docker Desktop instalado.
echo       IMPORTANTE: si Windows te pide REINICIAR el equipo,
echo       reinicia y vuelve a ejecutar este instalador.
echo.

:docker_detected
echo [2/3] Comprobando que Docker este en funcionamiento...
set INTENTOS=0
:docker_wait
docker info >nul 2>nul
if %errorlevel%==0 goto docker_ok
set /a INTENTOS+=1
if %INTENTOS% geq 60 (
    echo.
    echo [ERROR] Docker no responde despues de varios intentos.
    echo         Abre "Docker Desktop" desde el menu de inicio,
    echo         espera a que diga "Engine running" y vuelve a
    echo         ejecutar este instalador.
    pause
    exit /b 1
)
echo       Esperando al motor de Docker... (intento %INTENTOS%/60)
timeout /t 10 /nobreak >nul
goto docker_wait

:docker_ok
echo [2/3] Docker listo.

REM --- 2. Generar .env y arrancar la app (install.ps1) ---
echo [3/3] Instalando y arrancando PopLocal...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
if %errorlevel% neq 0 (
    echo.
    echo [ERROR] Algo fallo durante la instalacion. Revisa los mensajes de arriba.
    pause
    exit /b 1
)

echo.
echo Abriendo el navegador...
start "" "http://localhost:3000"

echo.
echo   ============================================
echo     Todo listo! Ya puedes cerrar esta ventana.
echo   ============================================
echo.
pause
