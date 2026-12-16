# ============================================
# !PopLocal - Instalador de un solo comando (Windows)
# Uso: .\install.ps1
# Requiere: Docker Desktop instalado y en marcha
# ============================================
$ErrorActionPreference = 'Stop'

Write-Host ""
Write-Host "  !PopLocal - Instalador" -ForegroundColor Cyan
Write-Host "  ======================" -ForegroundColor Cyan
Write-Host ""

# 1. Comprobar Docker
$null = Get-Command docker -ErrorAction SilentlyContinue
if (-not $?) {
    Write-Host "ERROR: Docker no esta instalado." -ForegroundColor Red
    Write-Host "Descargalo de https://www.docker.com/products/docker-desktop/" -ForegroundColor Yellow
    exit 1
}
docker info *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: Docker no esta en ejecucion. Abre Docker Desktop y vuelve a intentarlo." -ForegroundColor Red
    exit 1
}
Write-Host "[1/4] Docker detectado y en ejecucion" -ForegroundColor Green

# 2. Crear .env con secretos aleatorios si no existe
if (-not (Test-Path .env)) {
    Write-Host "[2/4] Creando .env con secretos aleatorios..." -ForegroundColor Green
    Copy-Item .env.example .env

    function New-RandomHex([int]$bytes) {
        $b = New-Object byte[] $bytes
        [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
        return (($b | ForEach-Object { $_.ToString('x2') }) -join '')
    }

    $adminPass = New-RandomHex 24
    $appPass   = New-RandomHex 24
    $jwtSecret = New-RandomHex 48

    $content = Get-Content .env -Raw
    $content = $content -replace [regex]::Escape('cambia_esta_password_administrativa'), $adminPass
    $content = $content -replace [regex]::Escape('cambia_esta_password_de_aplicacion'), $appPass
    $content = $content -replace [regex]::Escape('cambia_esto_por_un_secreto_aleatorio_de_al_menos_32_caracteres'), $jwtSecret
    Set-Content -Path .env -Value $content -NoNewline
} else {
    Write-Host "[2/4] .env ya existe, se mantiene" -ForegroundColor Green
}

# 3. Construir y arrancar
Write-Host "[3/4] Construyendo y arrancando contenedores (la primera vez tarda un poco)..." -ForegroundColor Green
docker compose up -d --build
if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: fallo el arranque. Revisa la salida de arriba." -ForegroundColor Red
    exit 1
}

# 4. Mostrar accesos
Write-Host "[4/4] Buscando tu IP local..." -ForegroundColor Green
Start-Sleep -Seconds 2
$ips = Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
    Select-Object -ExpandProperty IPAddress

Write-Host ""
Write-Host "  !PopLocal esta corriendo!" -ForegroundColor Green
Write-Host ""
Write-Host "  En esta PC:  http://localhost:3000" -ForegroundColor White
foreach ($ip in $ips) {
    Write-Host "  En la red local: http://$ip`:3000  (compartelo con tus amigos)" -ForegroundColor White
}
Write-Host ""
Write-Host "  Para detenerlo: docker compose down" -ForegroundColor DarkGray
Write-Host "  Documentacion:  README.md" -ForegroundColor DarkGray
Write-Host ""
