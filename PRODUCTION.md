# 🚀 PopLocal en producción (red local con HTTPS)

Guía de operación para correr PopLocal con HTTPS en tu red local usando Caddy
con certificado TLS interno (sin necesidad de dominio público).

---

## 1. Requisitos

- Docker Desktop corriendo.
- Archivo `.env` completo (ver `.env.example`).
- `DOMAIN` en `.env` apuntando a tu IP local para acceder desde otros dispositivos:
  ```
  DOMAIN=192.168.1.21
  ```

## 2. Arranque

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

Diferencias respecto a desarrollo:
- La app **no publica el puerto 3000**: todo el tráfico entra por Caddy (80/443).
- `NODE_ENV=production`: cookies `Secure`, HSTS activo.
- `JWT_EXPIRES_IN`: 1h por defecto, salvo que tu `.env` defina otro valor.
- `TRUST_PROXY=1` (rate limiting por IP real detrás de Caddy).
- Logs con rotación automática (10 MB × 3 archivos por servicio).

## 3. Acceso

| Dispositivo | URL |
|---|---|
| PC servidor | `https://localhost` o `https://<DOMAIN>` |
| Móvil / otros en la Wi-Fi | `https://<DOMAIN>` (ej. `https://192.168.1.21`) |

Health check ampliado (app + PostgreSQL + uptime):
```bash
curl -k https://localhost/health
```

## 4. Confiar en el certificado (evitar el aviso del navegador)

Caddy firma con su **CA interna**. Para que tus dispositivos confíen:

1. Extrae el certificado raíz (solo la primera vez):
   ```bash
   docker cp pop-caddy-1:/data/caddy/pki/authorities/local/root.crt caddy-root.crt
   ```
2. Instálalo según el dispositivo:
   - **Windows (automático):** `certutil -user -addstore -f Root caddy-root.crt`
     (o doble clic → *Instalar certificado* → *Entidades de certificación raíz de confianza*).
     Después **cierra y reabre el navegador**. En Firefox hay que importarlo aparte:
     *Ajustes → Privacidad y seguridad → Certificados → Ver certificados → Autoridades → Importar*.
     Nota: `curl.exe` de Windows puede pedir `--ssl-no-revoke` porque la CA interna no publica CRL;
     los navegadores no tienen este problema.
   - **Android:** Ajustes → Seguridad → *Instalar certificado CA* (usa `caddy-root.crt`).
   - **iOS:** Ajustes → General → VPN y gestión de dispositivos → instalar perfil;
     luego activar confianza en *Ajustes → General → Información → Confianza de certificados*.

> Sin instalar la CA puedes usar la app igualmente aceptando el aviso del navegador
> (el tráfico sigue cifrado).

## 5. Monitoreo

```bash
# Estado de los contenedores
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps

# Logs en vivo (rotan automáticamente)
docker logs -f pop-app-1
docker logs -f pop-caddy-1

# Salud de app + base de datos
curl -k https://localhost/health
```

Respuesta esperada:
```json
{ "status": "ok", "database": "ok", "uptime": 123, "timestamp": "..." }
```

## 6. Backups de PostgreSQL

```bash
# Backup (con fecha)
docker exec pop-postgres-1 pg_dump -U chat_user localchat > backup_$(Get-Date -Format yyyyMMdd_HHmm).sql

# Restaurar
Get-Content backup_YYYYMMDD_HHmm.sql | docker exec -i pop-postgres-1 psql -U chat_user localchat
```
*(En Linux/macOS usa `$(date +%Y%m%d_%H%M)` y `cat backup.sql | docker exec -i ...`)*

Recomendación: backup diario si el chat se usa de forma habitual.

## 7. Actualizaciones

```bash
git pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```
Las migraciones de BD se aplican solas al arrancar la app.

## 8. Modo HTTP local (sin certificados) — recomendado para uso en casa

Si no quieres instalar la CA en cada dispositivo, usa el modo HTTP en tu red local
(el tráfico no sale de tu Wi-Fi). Es el modo por defecto del proyecto:

```bash
docker stop pop-caddy-1          # detener Caddy (si estaba activo)
docker compose up -d --build app # app con puerto 3000 publicado
```

Acceso:
- PC: `http://localhost:3000`
- Móvil / otros dispositivos: `http://<IP-local>:3000` (ej. `http://192.168.1.21:3000`)

Sin avisos de certificado ni pasos extra en ningún dispositivo.

## 9. Volver a HTTPS (producción)

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```
Esto republica Caddy en 80/443 y retira el puerto 3000 directo.
