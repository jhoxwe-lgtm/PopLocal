import { query } from '../../config/db.js';

// Marca online conservando last_seen si ya estaba online (p. ej. al abrir una
// segunda pestaña). Devuelve el estado anterior para notificar solo cambios.
export async function userOnline(userId) {
    const result = await query(
        `WITH previous AS (
            SELECT is_online FROM users WHERE id = $1 FOR UPDATE
         )
         UPDATE users u
         SET is_online = TRUE,
             last_seen = CASE WHEN previous.is_online THEN u.last_seen ELSE NOW() END
         FROM previous
         WHERE u.id = $1
         RETURNING u.last_seen, previous.is_online AS was_online`,
        [userId]
    );
    return result.rows[0]
        ? { lastSeen: result.rows[0].last_seen, wasOnline: result.rows[0].was_online }
        : { lastSeen: null, wasOnline: false };
}

// Marca offline y actualiza last_seen solo si realmente estaba online.
export async function userOffline(userId) {
    const result = await query(
        `WITH previous AS (
            SELECT is_online FROM users WHERE id = $1 FOR UPDATE
         )
         UPDATE users u
         SET is_online = FALSE,
             last_seen = CASE WHEN previous.is_online THEN NOW() ELSE u.last_seen END
         FROM previous
         WHERE u.id = $1
         RETURNING u.last_seen, previous.is_online AS was_online`,
        [userId]
    );
    return result.rows[0]
        ? { lastSeen: result.rows[0].last_seen, wasOnline: result.rows[0].was_online }
        : { lastSeen: null, wasOnline: false };
}

// Al arrancar el servidor no hay conexiones Socket.io: cualquier usuario
// marcado como online en la base de datos es presencia obsoleta de un
// proceso anterior. No se toca last_seen para conservar la última vez real.
export async function reconcilePresence() {
    const result = await query(
        `UPDATE users SET is_online = FALSE WHERE is_online = TRUE`
    );
    if (result.rowCount > 0) {
        console.log(`🔄 Presencia reconciliada: ${result.rowCount} usuario(s) marcados offline`);
    }
    return result.rowCount;
}

export function handlePresence(socket) {
    // Heartbeat para mantener conexión viva
    socket.on('user:heartbeat', () => {
        socket.emit('user:heartbeat_ack', { timestamp: Date.now() });
    });

    // Usuario indica que está activo (focus tab, etc)
    socket.on('user:active', async () => {
        const { userId } = socket.user;
        try {
            await query(
                `UPDATE users SET last_seen = NOW() WHERE id = $1`,
                [userId]
            );
        } catch (err) {
            console.error('Error actualizando last_seen:', err);
        }
    });
}
