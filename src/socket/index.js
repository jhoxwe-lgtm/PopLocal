import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { query } from '../config/db.js';
import { setIO, joinUserRoom, leaveUserRoom } from './utils.js';
import { handlePresence, userOnline, userOffline, reconcilePresence } from './handlers/presence.js';
import { handleFriends } from './handlers/friends.js';
import { handleMessages } from './handlers/messages.js';
import { markPendingDelivered } from '../services/messages.js';

const connectedUsers = new Map(); // socket.id -> { userId, socket, tokenHash }
let ioInstance = null;
let presenceReady = Promise.resolve();
const presenceQueues = new Map(); // userId -> Promise (serializa cambios de presencia)

function hasActiveConnection(userId) {
    for (const entry of connectedUsers.values()) {
        if (entry.userId === userId) return true;
    }
    return false;
}

// Actualiza la presencia en BD según las conexiones reales de Socket.io y
// notifica a todos los clientes. Se serializa por usuario para que una
// reconexión rápida no deje un estado offline tardío.
function syncUserPresence(userId) {
    const previous = presenceQueues.get(userId) || Promise.resolve();
    const next = previous
        .catch(() => {})
        .then(async () => {
            const online = hasActiveConnection(userId);
            try {
                const presence = online
                    ? await userOnline(userId)
                    : await userOffline(userId);
                // Notificar solo transiciones reales online <-> offline
                // Al ir ONLINE: lastSeen = null (están online ahora)
                // Al ir OFFLINE: lastSeen = timestamp real de desconexión
                if (presence.wasOnline !== online) {
                    const notifyLastSeen = online ? null : presence.lastSeen;
                    notifyStatus(ioInstance, userId, online, notifyLastSeen);
                }
            } catch (err) {
                console.error('Error actualizando presencia:', err);
            }
        })
        .finally(() => {
            if (presenceQueues.get(userId) === next) presenceQueues.delete(userId);
        });

    presenceQueues.set(userId, next);
    return next;
}

export function initializeSocket(io) {
    setIO(io);
    ioInstance = io;

    // Reconciliar presencia antes de aceptar conexiones nuevas
    presenceReady = reconcilePresence().catch(err => {
        console.error('Error reconciliando presencia al arrancar:', err);
    });

    // Middleware de autenticación para Socket.io
    io.use(async (socket, next) => {
        try {
            await presenceReady;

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

        // Guardar conexión y unir a room personal. La room user:<id> agrupa
        // todas las pestañas/dispositivos del mismo usuario.
        connectedUsers.set(socket.id, { userId, socket, tokenHash: socket.tokenHash });
        joinUserRoom(socket, userId);

        // Socket.io es la fuente de verdad de la presencia
        syncUserPresence(userId);

        // Entregar mensajes pendientes al usuario que acaba de conectar
        markPendingDelivered(userId).catch(err => {
            console.error('Error marcando mensajes entregados:', err);
        });

        // Registrar handlers
        handlePresence(socket);
        handleFriends(socket);
        handleMessages(socket);

        // Desconexión
        socket.on('disconnect', (reason) => {
            console.log(`🔌 Usuario desconectado: ${username} (${reason})`);
            connectedUsers.delete(socket.id);
            leaveUserRoom(socket, userId);

            // Solo se marca offline si no quedan otras pestañas/dispositivos
            syncUserPresence(userId);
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
    }, 60 * 60 * 1000).unref();

    console.log('✅ Socket.io inicializado');
}

// Notifica a todos los clientes conectados (autenticados) el cambio de estado,
// para que la lista de usuarios y los chats muestren online/offline al día.
function notifyStatus(io, userId, isOnline, lastSeen = null) {
    if (!io) return;
    io.emit('user:status', { userId, isOnline, lastSeen });
}

// Desconecta únicamente las conexiones Socket.io asociadas a una sesión
// (tokenHash). Las demás pestañas del mismo navegador comparten cookie y
// sesión, así que también se desconectan; otros dispositivos con sesiones
// distintas siguen conectados y conservan su presencia.
export function disconnectSessionSockets(tokenHash) {
    const affectedUsers = new Set();
    for (const [socketId, entry] of connectedUsers.entries()) {
        if (entry.tokenHash === tokenHash) {
            affectedUsers.add(entry.userId);
            connectedUsers.delete(socketId);
            entry.socket.disconnect(true);
        }
    }
    for (const userId of affectedUsers) {
        syncUserPresence(userId);
    }
}

// Desconecta todas las conexiones Socket.io activas de un usuario
export function disconnectUserSockets(userId) {
    const affected = new Set();
    for (const [socketId, entry] of connectedUsers.entries()) {
        if (entry.userId === userId) {
            affected.add(socketId);
            connectedUsers.delete(socketId);
            entry.socket.disconnect(true);
        }
    }
    if (affected.size > 0) syncUserPresence(userId);
}

// Exportar para uso en rutas HTTP
export { connectedUsers };
