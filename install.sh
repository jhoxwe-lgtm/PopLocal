#!/usr/bin/env bash
# ============================================
# !PopLocal - Instalador de un solo comando (Linux/macOS)
# Uso: bash install.sh
# Requiere: Docker Engine + Compose instalados
# ============================================
set -Eeuo pipefail

echo ""
echo "  !PopLocal - Instalador"
echo "  ======================"
echo ""

# 1. Comprobar Docker
if ! command -v docker >/dev/null 2>&1; then
    echo "ERROR: Docker no esta instalado." >&2
    echo "Sigue las instrucciones de https://docs.docker.com/get-docker/" >&2
    exit 1
fi
if ! docker info >/dev/null 2>&1; then
    echo "ERROR: Docker no esta en ejecucion (o faltan permisos; prueba con sudo)." >&2
    exit 1
fi
echo "[1/4] Docker detectado"

# 2. Crear .env con secretos aleatorios si no existe
if [ ! -f .env ]; then
    echo "[2/4] Creando .env con secretos aleatorios..."
    cp .env.example .env
    admin_pass=$(openssl rand -hex 24)
    app_pass=$(openssl rand -hex 24)
    jwt_secret=$(openssl rand -hex 48)
    sed -i.bak \
        -e "s/cambia_esta_password_administrativa/$admin_pass/" \
        -e "s/cambia_esta_password_de_aplicacion/$app_pass/" \
        -e "s/cambia_esto_por_un_secreto_aleatorio_de_al_menos_32_caracteres/$jwt_secret/" \
        .env
    rm -f .env.bak
else
    echo "[2/4] .env ya existe, se mantiene"
fi

# 3. Construir y arrancar
echo "[3/4] Construyendo y arrancando contenedores..."
docker compose up -d --build

# 4. Mostrar accesos
echo "[4/4] Buscando tu IP local..."
sleep 2
echo ""
echo "  !PopLocal esta corriendo!"
echo ""
echo "  En esta PC:  http://localhost:3000"
if command -v hostname >/dev/null 2>&1; then
    ip=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
    [ -n "$ip" ] && echo "  En la red local: http://$ip:3000  (compartelo con tus amigos)"
fi
echo ""
echo "  Para detenerlo: docker compose down"
echo ""
