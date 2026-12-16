# 💬 !PopLocal

Chat privado 1 a 1 para red local (WiFi/LAN), con cuentas de usuario, solicitudes de amistad, estado en línea/desconectado, mensajes en tiempo real y historial persistente en PostgreSQL. Funciona desde navegador web y desde Android sin instalar nada.

## Arquitectura

- **Backend**: Node.js 20 + Express + Socket.io
- **Base de datos**: PostgreSQL 15
- **Frontend**: HTML/CSS/JavaScript vanilla (módulos ES, sin build)
- **Autenticación**: bcrypt + JWT en cookie `HttpOnly` + sesiones revocables en BD (hash SHA-256 del token)
- **Tiempo real**: Socket.io (WebSocket con fallback a polling)
- **Docker Compose**: `postgres` + `app`

```
pop/
├── server.js                 # Entrada Express + Socket.io
├── src/
│   ├── config/               # DB y variables de entorno (zod)
│   ├── middleware/           # auth, validación (zod), rate limiting
│   ├── routes/               # auth, users, friends, messages
│   ├── socket/               # autenticación y handlers de Socket.io
├── public/                   # Frontend (index.html, chat.html, js/, style.css)
├── database/init.sql         # Esquema de PostgreSQL
├── tests/                    # Scripts de auditoría (REST, sockets, frontend)
├── docker-compose.yml
└── Dockerfile
```

## Requisitos

- Docker Desktop (Windows/macOS) o Docker Engine + Compose (Linux)

## Arranque

```powershell
cd C:\Users\jhoxw\OneDrive\Documentos\testeo\pop
docker compose up -d --build
```

Comprobar estado:

```powershell
docker compose ps
docker logs pop-app-1
```

La app queda en el puerto **3000**. Para detenerla:

```powershell
docker compose down
```

Los datos (usuarios, amigos, mensajes) se guardan en el volumen `postgres_data` y sobreviven a reinicios. Para **borrar todo** y empezar de cero: `docker compose down -v`.

## Cómo usarla

1. Abre la app (ver secciones siguientes).
2. En la pantalla de login, pestaña **Registrarse**, crea tu usuario (nombre de usuario, email y contraseña de mínimo 8 caracteres).
3. En la pestaña **Usuarios** verás a los demás usuarios registrados y su estado (en línea / última vez).
4. Pulsa el botón de agregar (icono de persona con +) junto a un usuario para enviarle una solicitud.
5. La otra persona verá la solicitud en **Solicitudes** (con un badge rojo) y podrá **Aceptar** o **Rechazar**.
6. Cuando la acepte, aparecerá en **Chats**. Abre el chat y escribe: los mensajes llegan en tiempo real, con indicador de "escribiendo...", confirmación de leído (✓✓) y se guardan en la base de datos.
7. En la cabecera de un chat, el botón **⋯** permite eliminar a un amigo (con confirmación).
8. Menú de usuario (arriba a la derecha): perfil y **Cerrar sesión**.

## Acceso desde Android y otros dispositivos (misma WiFi)

1. Averigua la IP local de tu PC: `ipconfig` → busca la dirección IPv4 de tu adaptador WiFi (ej. `192.168.1.50`).
2. En el móvil (misma red WiFi), abre el navegador (Chrome, Firefox...) y entra a:

   ```
   http://192.168.1.50:3000
   ```

3. Si no carga, permite el puerto 3000 en el Firewall de Windows (PowerShell como administrador):

   ```powershell
   New-NetFirewallRule -DisplayName "!PopLocal 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
   ```

   (También puedes aceptar el aviso de Windows Firewall la primera vez que arranca Docker.)

> El certificado no es necesario para una red local: la app funciona por HTTP dentro de tu WiFi. No la expongas directamente a Internet sin poner HTTPS delante (por ejemplo Caddy/Nginx como proxy inverso).

## Seguridad

- Contraseñas con bcrypt (coste 12).
- JWT firmado con secreto aleatorio de 96 caracteres, almacenado en cookie `HttpOnly` + `SameSite=Lax`; sesiones revocables en el servidor (logout invalida el token).
- Validación de todas las entradas con zod (registro, login, perfiles, búsqueda, mensajes, UUIDs).
- Consultas SQL parametrizadas (sin inyección SQL).
- Rate limiting: 300 peticiones/15 min por IP en la API; 20 intentos fallidos/15 min en login/registro.
- Mensajes solo permitidos entre amigos (comprobado en REST y en Socket.io); acceso a conversaciones ajenas bloqueado.
- XSS mitigado escapando todo el contenido dinámico en el frontend.
- PostgreSQL solo publicado en `127.0.0.1:5432` (no accesible desde la red local).
- Estáticos sin caché larga para que los clientes reciban siempre la última versión.

Los secretos (`JWT_SECRET`, `POSTGRES_PASSWORD`) se leen de un archivo `.env` no versionado. Copia `.env.example` a `.env` y genera valores aleatorios propios; antes de usar la app fuera de una red de confianza, usa HTTPS (la cookie `Secure` se activa sola con `NODE_ENV=production` o `FRONTEND_URL` con `https://`).

## Pruebas / auditoría

Los scripts de `tests/` cubren:

| Script | Qué verifica |
| --- | --- |
| `audit.mjs` | REST: registro, login, sesión, usuarios, solicitudes, amistad, mensajería, permisos, logout (45 checks) |
| `socket-audit.mjs` | Socket.io: autenticación, online/offline, solicitud/aceptación en vivo, mensajes, typing, leído (20 checks) |
| `reject-audit.mjs` | Flujo de rechazo de solicitudes y reenvío (9 checks) |
| `frontend-audit.mjs` | Frontend real con jsdom + fetch con cookies + Socket.io (login 14 checks, chat 40 checks) |
| `security-attack-sim.mjs` | Simulador de ataques: auth, JWT falsificado, SQLi, IDOR/UUID, fuga de emails, cabeceras, XSS/CSP, rate limit y logout en sockets (42 checks) |

Ejecución dentro del contenedor (los scripts de socket/frontend necesitan `socket.io-client` y `jsdom` instalados en `/tmp` del contenedor):

```powershell
# Copiar tests y frontend al contenedor e instalar dependencias de prueba en /tmp
docker cp tests pop-app-1:/tmp/tests
docker cp public pop-app-1:/tmp/pub
docker exec pop-app-1 sh -c "cd /tmp && npm install socket.io-client@4 jsdom --no-fund --no-audit --silent"

# REST, sockets y rechazo
docker exec pop-app-1 node /tmp/tests/audit.mjs
docker exec pop-app-1 node /tmp/tests/socket-audit.mjs
docker exec pop-app-1 node /tmp/tests/reject-audit.mjs

# Frontend (jsdom): preparar copias y ejecutar login y chat
docker exec pop-app-1 sh -c "mkdir -p /tmp/jsfront /tmp/html && cp /tmp/pub/js/*.js /tmp/jsfront/ && cp /tmp/pub/chat.html /tmp/pub/index.html /tmp/html/"
docker exec pop-app-1 node /tmp/tests/frontend-audit.mjs login
docker exec pop-app-1 node /tmp/tests/frontend-audit.mjs chat
```
