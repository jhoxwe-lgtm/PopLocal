import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { query } from '../config/db.js';
import { setIO, joinUserRoom, leaveUserRoom } from './utils.js';
import { handlePresence, userOnline, userOffline } from './handlers/presence.js';
import { handleFriends } from './handlers/friends.js';
import { handleMessages } from './handlers/messages.js';

const connectedUsers = new Map(); // socket.id -> { userId, socket, tokenHash }
let ioInstance = null;

export function initializeSocket(io) {
    setIO(io);
    ioInstance = io;

    // Middleware de autenticación para Socket.io
    io.use(async (socket, next) => {
        try {
            // Token viene en handshake.auth o en las cookies de la petición
            const cookieHeader = socket.handshake.headers.cookie || '';
            const cookieToken = cookieHeader
                .split(';')
                .map(c => c.trim())
                .find(c => c.startsWith('token='))
                ?.slice('token='.length);
            const token = socket.handshake.auth?.token || cookieToken;

            if (!token) {
                return next(new Error('No autenticado'));
            }

            // Verificar JWT
            let decoded;
            try {
                decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
            } catch (err) {
                return next(new Error('Token inválido'));
            }

            // Verificar sesión en BD
            const { createHash } = await import('crypto');
            const tokenHash = createHash('sha256').update(token).digest('hex');

            const sessionResult = await query(
                `SELECT s.user_id AS "userId", s.user_id,
                        u.username, u.avatar_url, u.is_online, u.is_online AS "isOnline"
                 FROM sessions s
                 JOIN users u ON u.id = s.user_id
                 WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
                [tokenHash]
            );

            if (sessionResult.rows.length === 0) {
                return next(new Error('Sesión inválida'));
            }

            socket.user = sessionResult.rows[0];
            socket.tokenHash = tokenHash;
            next();
        } catch (err) {
            next(new Error('Error de autenticación'));
        }
    });

    io.on('connection', (socket) => {
        const { userId, username } = socket.user;
        console.log(`🔌 Usuario conectado: ${username} (${userId})`);

        // Guardar conexión
        connectedUsers.set(socket.id, { userId, socket, tokenHash: socket.tokenHash });

        // Unir a room personal
        joinUserRoom(socket, userId);

        // Actualizar estado online en BD y notificar a todos los conectados
        userOnline(userId)
            .then(() => notifyStatus(io, userId, true))
            .catch(err => console.error('Error marcando online:', err));

        // Registrar handlers
        handlePresence(socket);
        handleFriends(socket);
        handleMessages(socket);

        // Desconexión
        socket.on('disconnect', async (reason) => {
            console.log(`🔌 Usuario desconectado: ${username} (${reason})`);
            connectedUsers.delete(socket.id);

            // Verificar si el usuario tiene otras conexiones abiertas
            const otherConnections = Array.from(connectedUsers.values()).some(u => u.userId === userId);

            if (!otherConnections) {
                // Usuario completamente desconectado
                try {
                    await userOffline(userId);
                } catch (err) {
                    console.error('Error marcando offline:', err);
                }
                notifyStatus(io, userId, false);
            }

            leaveUserRoom(socket, userId);
        });

        // Error handling
        socket.on('error', (err) => {
            console.error(`Socket error for ${username}:`, err);
        });
    });

    // Limpiar sesiones expiradas cada hora y cortar sockets con sesión revocada/expirada
    setInterval(async () => {
        try {
            await query(`DELETE FROM sessions WHERE expires_at < NOW()`);
            const valid = await query(`SELECT token_hash FROM sessions WHERE expires_at > NOW()`);
            const validHashes = new Set(valid.rows.map(r => r.token_hash));
            for (const entry of connectedUsers.values()) {
                if (!validHashes.has(entry.tokenHash)) {
                    entry.socket.disconnect(true);
                }
            }
        } catch (err) {
            console.error('Error limpiando sesiones:', err);
        }
    }, 60 * 60 * 1000);

    console.log('✅ Socket.io inicializado');
}

// Notifica a todos los clientes conectados (autenticados) el cambio de estado,
// para que la lista de usuarios y los chats muestren online/offline al día.
function notifyStatus(io, userId, isOnline) {
    io.emit('user:status', { userId, isOnline });
}

// Desconecta todas las conexiones Socket.io activas de un usuario
// (se usa al hacer logout para revocar también la sesión en tiempo real)
export function disconnectUserSockets(userId) {
    if (ioInstance) {
        ioInstance.in(`user:${userId}`).disconnectSockets(true);
    }
}

// Exportar para uso en rutas HTTP
export { connectedUsers };
