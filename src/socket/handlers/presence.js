import { query } from '../../config/db.js';
import { emitToUser } from '../utils.js';

export async function userOnline(userId) {
    await query(
        `UPDATE users SET is_online = TRUE, last_seen = NOW() WHERE id = $1`,
        [userId]
    );
}

export async function userOffline(userId) {
    await query(
        `UPDATE users SET is_online = FALSE, last_seen = NOW() WHERE id = $1`,
        [userId]
    );
}

export function handlePresence(socket) {
    // Heartbeat para mantener conexión viva
    socket.on('user:heartbeat', () => {
        socket.emit('user:heartbeat_ack', { timestamp: Date.now() });
    });

    // Usuario indica que está activo (focus tab, etc)
    socket.on('user:active', async () => {
        const { userId } = socket.user;
        await query(
            `UPDATE users SET last_seen = NOW() WHERE id = $1`,
            [userId]
        );
    });
}