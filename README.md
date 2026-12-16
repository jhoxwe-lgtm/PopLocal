# 💬 !PopLocal

> Chat privado 1 a 1 para tu red local (WiFi/LAN). Sin instalar apps: funciona desde el navegador del PC o del móvil.

![Node.js](https://img.shields.io/badge/Node.js-20-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-4-000000?logo=express&logoColor=white)
![Socket.io](https://img.shields.io/badge/Socket.io-4-010101?logo=socket.io&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker_Compose-2496ED?logo=docker&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)

## ✨ Características

- 👤 **Cuentas de usuario** con registro e inicio de sesión (usuario, email y contraseña).
- 🤝 **Solicitudes de amistad**: enviar, aceptar o rechazar, y eliminar amigos.
- 🔎 **Directorio de usuarios** con estado en línea / última vez conectado.
- 💬 **Mensajería en tiempo real** con indicador de "escribiendo...", confirmación de leído (✓✓) y historial guardado en PostgreSQL.
- 📱 **Diseño responsive** optimizado para PC y móvil (teclado, safe areas, paneles adaptables).
- 🔒 **Seguridad desde el diseño**: ver [Seguridad](#-seguridad).

## 🧱 Arquitectura

| Capa | Tecnología |
| --- | --- |
| Backend | Node.js 20, Express, Socket.io |
| Base de datos | PostgreSQL 15 |
| Frontend | HTML, CSS y JavaScript vanilla (módulos ES, sin build) |
| Autenticación | bcrypt + JWT en cookie `HttpOnly` + sesiones revocables en BD |
| Tiempo real | Socket.io (WebSocket con fallback a polling) |
| Despliegue | Docker Compose (`app` + `postgres`) |

```text
PopLocal/
├── server.js                  # Entrada de Express + Socket.io
├── src/
│   ├── config/                # Conexión a BD y validación de variables de entorno
│   ├── middleware/            # Autenticación, validación (zod), rate limiting
│   ├── routes/                # auth, users, friends, messages
│   └── socket/                # Autenticación y handlers de Socket.io
├── public/                    # Frontend: index.html, chat.html, js/, style.css
├── database/init.sql          # Esquema de PostgreSQL
├── tests/                     # Auditorías REST, sockets, frontend y seguridad
├── docker-compose.yml
└── Dockerfile
```

## 📋 Requisitos

- Docker Desktop (Windows/macOS) o Docker Engine + Compose (Linux).

## 🚀 Inicio rápido (un solo comando)

### Windows: doble clic en `Instalar-PopLocal.bat`

La opción más simple: haz **doble clic** en `Instalar-PopLocal.bat` y el instalador lo hace todo:

1. Instala Docker Desktop automáticamente si no lo tienes (con `winget`).
2. Espera a que el motor de Docker esté listo.
3. Genera el `.env` con secretos aleatorios seguros.
4. Construye y arranca la app, y abre tu navegador en `http://localhost:3000`.

Solo tendrás que confirmar la ventana de administrador de Docker la primera vez.

### Alternativas

**Windows (si ya tienes Docker):**

```powershell
.\install.ps1
```

**Linux/macOS:**

```bash
bash install.sh
```

El instalador detecta Docker, genera el `.env` con secretos aleatorios seguros (contraseñas de PostgreSQL y JWT), construye las imágenes y arranca la app. Al terminar te muestra los enlaces:

- `http://localhost:3000` (esta PC)
- `http://IP-local:3000` (para compartir con amigos de la misma WiFi)

> Si prefieres configurarlo a mano, sigue los pasos manuales de abajo.

### Pasos manuales

1. **Configura los secretos.** Copia `.env.example` a `.env` y genera contraseñas distintas para el administrador de PostgreSQL, el usuario de aplicación y JWT.

   ```powershell
   Copy-Item .env.example .env
   ```

   En Linux/macOS: `cp .env.example .env`.

2. **Arranca los contenedores.**

   ```bash
   docker compose up -d --build
   ```

3. **Comprueba el estado.**

   ```bash
   docker compose ps
   docker logs pop-app-1
   ```

4. **Abre la app** en [http://localhost:3000](http://localhost:3000).

Para detenerla: `docker compose down`.

Los datos (usuarios, amigos y mensajes) viven en el volumen `postgres_data` y sobreviven a reinicios. Para **borrar todo** y empezar de cero: `docker compose down -v`.

## 🧭 Cómo usarla

1. En la pantalla de login, abre la pestaña **Registrarse** y crea tu usuario (contraseña de mínimo 8 caracteres).
2. En **Usuarios** verás a las demás personas registradas y su estado.
3. Pulsa el botón de agregar junto a un usuario para enviarle una solicitud.
4. La otra persona la verá en **Solicitudes** (con un badge rojo) y podrá **Aceptar** o **Rechazar**.
5. Cuando la acepte, aparecerá en **Chats**. Abre el chat y escribe: los mensajes llegan en tiempo real y se guardan en la base de datos.
6. En la cabecera de un chat, el botón **⋯** permite eliminar a un amigo (con confirmación).
7. Menú de usuario (arriba a la derecha): perfil y **Cerrar sesión**.

## 👥 Cómo se unen los amigos (importante)

La app funciona con **una única instancia central**: todos los usuarios chatean entre sí a través de la MISMA base de datos. Si cada uno instala la app en su casa, tendrían dos chats separados que no se comunican.

Formas de que tus amigos se unan, de más simple a más completa:

1. **Misma WiFi (casa/oficina):** instala la app con `install.ps1` / `install.sh` y comparte el enlace `http://IP-local:3000`. Tus amigos solo necesitan el navegador.
2. **Desde otra casa, sin abrir puertos (recomendado):** instala [Tailscale](https://tailscale.com) (gratis) en el servidor y en el equipo de tu amigo. Tu amigo entra a `http://nombre-del-servidor:3000` a través de la red privada de Tailscale. Cifrado extremo a extremo, sin exposición pública.
3. **Desde cualquier lugar, público:** usa el despliegue con dominio y HTTPS (`docker-compose.prod.yml`) o un VPS pequeño. Tu amigo solo entra al enlace con el navegador.

Tu amigo NUNCA necesita instalar Docker ni clonar el repositorio; solo el navegador (o Tailscale si eliges la opción 2).

## 📱 Acceso desde el móvil u otro dispositivo (misma WiFi)

1. Averigua la IP local de tu PC: ejecuta `ipconfig` y busca la dirección IPv4 del adaptador WiFi (por ejemplo `192.168.1.50`).
2. Desde el navegador del móvil, conectado a la misma WiFi, entra a:

   ```text
   http://192.168.1.50:3000
   ```

3. Si no carga, permite el puerto 3000 en el Firewall de Windows (PowerShell como administrador):

   ```powershell
   New-NetFirewallRule -DisplayName "PopLocal 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
   ```

   Si tu red WiFi está configurada como "Pública" en Windows, cambia `-Profile Private` por `-Profile Any -RemoteAddress LocalSubnet` para limitarlo a tu red local.

> La app funciona por HTTP dentro de la red local. No la expongas directamente a Internet sin poner HTTPS delante (por ejemplo Caddy o Nginx como proxy inverso).

## 🌐 Despliegue en Internet

El archivo `docker-compose.prod.yml` añade Caddy como proxy inverso y obtiene/renueva automáticamente el certificado HTTPS de Let's Encrypt.

Requisitos:

1. Un dominio, por ejemplo `chat.example.com`.
2. Registros DNS `A`/`AAAA` apuntando al servidor.
3. Puertos 80 y 443 permitidos en el firewall y router.
4. Secretos reales y únicos en `.env`.

Configura `.env`:

```dotenv
DOMAIN=chat.example.com
NODE_ENV=production
FRONTEND_URL=https://chat.example.com
JWT_EXPIRES_IN=1h
POSTGRES_ADMIN_USER=chat_admin
POSTGRES_ADMIN_PASSWORD=una-clave-larga-aleatoria
POSTGRES_APP_USER=chat_app
POSTGRES_APP_PASSWORD=otra-clave-larga-aleatoria
JWT_SECRET=un-secreto-aleatorio-de-96-caracteres
DATABASE_SSL=false
DATABASE_SSL_REJECT_UNAUTHORIZED=true
```

Si PostgreSQL está en otro servidor o proveedor, configura también
`DATABASE_URL=postgresql://...` apuntando al proveedor y usa `DATABASE_SSL=true`,
`DATABASE_SSL_REJECT_UNAUTHORIZED=true` y proporciona el certificado CA en
`DATABASE_SSL_CA`. Si PostgreSQL permanece en el mismo host Docker, la red
interna de Docker puede mantenerse con `DATABASE_SSL=false`.

Arranca la versión pública:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

La aplicación no publica el puerto 3000 en este modo; solo Caddy expone 80/443.
No uses `docker compose down -v` en producción: elimina todos los datos.

## 🔐 Seguridad

- Contraseñas con hash **bcrypt** (coste 12).
- **JWT** en cookie `HttpOnly` + `SameSite=Strict`, con sesiones revocables en el servidor: el logout invalida el token y desconecta los sockets activos.
- **Protección CSRF** mediante validación estricta de `Origin`/`Referer` en operaciones autenticadas; se admite también el origen del host local para acceso desde Android por IP.
- **Validación con zod** en todas las entradas (registro, login, búsqueda, mensajes, UUIDs, paginación).
- **Consultas SQL parametrizadas** (sin inyección SQL).
- **Rate limiting**: 300 peticiones/15 min por IP en la API; 20 intentos fallidos/15 min en login y registro; límites en sockets para mensajes y solicitudes.
- **Permisos**: solo se puede escribir y ver conversaciones con amigos (comprobado en REST y en Socket.io).
- **XSS** mitigado escapando el contenido dinámico en el frontend y con **Helmet + CSP**.
- **Cookies `Secure`** automáticas si `NODE_ENV=production` o `FRONTEND_URL` usa `https://`.
- **PostgreSQL no se publica al host**: solo es accesible desde la red interna de Docker.
- El contenedor de la aplicación se ejecuta como usuario no root, sin privilegios adicionales, con filesystem de solo lectura y sin montar el código fuente del host.
- PostgreSQL se inicializa con un usuario administrativo separado del usuario de aplicación. La aplicación no usa `SUPERUSER`, `CREATEDB`, `CREATEROLE` ni `BYPASSRLS`.
- Para PostgreSQL remoto se puede activar TLS con validación de CA; nunca uses `rejectUnauthorized=false`.
- Archivos estáticos sin caché larga para recibir siempre la última versión.

Los secretos (`JWT_SECRET`, `POSTGRES_ADMIN_PASSWORD`, `POSTGRES_APP_PASSWORD`) se leen de `.env`, que no se sube al repositorio. Genera valores propios y distintos para cada instalación.

## ⚙️ Variables de entorno

| Variable | Obligatoria | Descripción |
| --- | --- | --- |
| `POSTGRES_ADMIN_USER` | No | Usuario administrativo usado solo para inicializar PostgreSQL (por defecto `chat_user`) |
| `POSTGRES_ADMIN_PASSWORD` | Sí | Contraseña administrativa de PostgreSQL |
| `POSTGRES_APP_USER` | No | Usuario limitado usado por la aplicación (por defecto `chat_app`) |
| `POSTGRES_APP_PASSWORD` | Sí | Contraseña del usuario limitado de la aplicación |
| `JWT_SECRET` | Sí | Secreto para firmar los JWT (mínimo 32 caracteres) |
| `DATABASE_URL` | Sí | Cadena de conexión PostgreSQL |
| `JWT_EXPIRES_IN` | No | Duración de la sesión (por defecto `7d`) |
| `PORT` | No | Puerto del servidor (por defecto `3000`) |
| `NODE_ENV` | No | `development`, `production` o `test` |
| `TRUST_PROXY` | No | Saltos de proxy confiables; usa `1` detrás de Caddy/Nginx |
| `FRONTEND_URL` | No | Origen permitido para CORS (por defecto `http://localhost:3000`) |
| `DOMAIN` | Producción | Dominio usado por Caddy para HTTPS |
| `DATABASE_SSL` | No | `true` para PostgreSQL remoto con TLS; por defecto `false` |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | No | Debe ser `true` en producción |
| `DATABASE_SSL_CA` | No | Certificado CA PEM del proveedor PostgreSQL |
| `RATE_LIMIT_WINDOW_MS` | No | Ventana del rate limit en ms (por defecto `900000`) |
| `RATE_LIMIT_MAX_REQUESTS` | No | Máximo de peticiones por ventana (por defecto `300`) |

## 🧪 Pruebas y auditoría

| Script | Qué verifica |
| --- | --- |
| `tests/audit.mjs` | REST: registro, login, sesión, usuarios, solicitudes, amistad, mensajería, permisos y logout (45 checks) |
| `tests/socket-audit.mjs` | Socket.io: autenticación, online/offline, solicitudes en vivo, mensajes, typing y leído (20 checks) |
| `tests/reject-audit.mjs` | Flujo de rechazo de solicitudes y reenvío (9 checks) |
| `tests/frontend-audit.mjs` | Frontend real con jsdom + fetch con cookies + Socket.io (login 14 checks, chat 40 checks) |
| `tests/security-attack-sim.mjs` | Simulador de ataques: JWT falsificado, SQLi, IDOR/UUID, fuga de emails, CSRF, cabeceras, XSS/CSP, rate limit y logout en sockets (43 checks) |

Los scripts se ejecutan dentro del contenedor `pop-app-1`. Los de socket y frontend necesitan `socket.io-client` y `jsdom` en `/tmp` del contenedor:

```bash
# Copiar tests y frontend al contenedor e instalar dependencias de prueba en /tmp
docker cp tests pop-app-1:/tmp/tests
docker cp public pop-app-1:/tmp/pub
docker exec pop-app-1 sh -c "cd /tmp && npm install socket.io-client@4 jsdom --no-fund --no-audit --silent"

# REST, sockets y rechazo
docker exec pop-app-1 node /tmp/tests/audit.mjs
docker exec pop-app-1 node /tmp/tests/socket-audit.mjs
docker exec pop-app-1 node /tmp/tests/reject-audit.mjs

# Frontend (jsdom)
docker exec pop-app-1 sh -c "mkdir -p /tmp/jsfront /tmp/html && cp /tmp/pub/js/*.js /tmp/jsfront/ && cp /tmp/pub/chat.html /tmp/pub/index.html /tmp/html/"
docker exec pop-app-1 node /tmp/tests/frontend-audit.mjs login
docker exec pop-app-1 node /tmp/tests/frontend-audit.mjs chat

# Simulador de ataques
docker exec pop-app-1 node /tmp/tests/security-attack-sim.mjs
```

> Los tests crean usuarios de prueba con correos `@test.chat` y `@t.chat`. Para limpiarlos:
>
> ```bash
> docker exec pop-postgres-1 psql -U chat_user -d localchat -c "DELETE FROM users WHERE email LIKE '%@test.chat' OR email LIKE '%@t.chat';"
> ```

## 🛠️ Solución de problemas

- **La app no arranca**: revisa `docker compose logs app`; lo más común es que falten `POSTGRES_ADMIN_PASSWORD`, `POSTGRES_APP_PASSWORD` o `JWT_SECRET` en `.env`.
- **No carga desde el móvil**: confirma que ambos dispositivos están en la misma WiFi, usa la IPv4 correcta y revisa la regla del firewall (puerto TCP 3000).
- **Cambios en `package.json` o `Dockerfile`**: reconstruye con `docker compose up -d --build`. Los cambios en `public/`, `src/` y `server.js` se reflejan por volumen montado.

## 📄 Licencia

MIT.
