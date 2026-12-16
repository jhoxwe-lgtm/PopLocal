import { query } from '../../config/db.js';
import { emitToUser, isUuid, checkRateLimit } from '../utils.js';

export function handleMessages(socket) {
    const { userId } = socket.user;

    // Enviar mensaje
    socket.on('message:send', async (data) => {
        try {
            const { toUserId, content } = data || {};

            // Límite equivalente al de la API REST (30 mensajes/min)
            if (!checkRateLimit(`msg:${userId}`, 60 * 1000, 30)) {
                return socket.emit('message:error', { error: 'Demasiados mensajes. Espera un momento.' });
            }

            if (!isUuid(toUserId)) {
                return socket.emit('message:error', { error: 'Destinatario inválido' });
            }

            if (typeof content !== 'string' || content.trim().length === 0) {
                return socket.emit('message:error', { error: 'Mensaje vacío' });
            }

            if (content.length > 5000) {
                return socket.emit('message:error', { error: 'Mensaje demasiado largo' });
            }

            if (toUserId === userId) {
                return socket.emit('message:error', { error: 'No puedes enviarte mensajes a ti mismo' });
            }

            // Verificar amistad
            const friendship = await query(
                `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
                [userId, toUserId]
            );

            if (friendship.rows.length === 0) {
                return socket.emit('message:error', { error: 'Solo puedes enviar mensajes a amigos' });
            }

            // Crear mensaje
            const result = await query(
                `INSERT INTO messages (sender_id, receiver_id, content)
                 VALUES ($1, $2, $3)
                 RETURNING id, sender_id, receiver_id, content, read_at, created_at`,
                [userId, toUserId, content.trim()]
            );

            const message = result.rows[0];

            // Confirmar al remitente
            socket.emit('message:sent', { message });

            // Enviar al destinatario
            emitToUser(toUserId, 'message:new', { message });

        } catch (err) {
            console.error('Send message socket error:', err);
            socket.emit('message:error', { error: 'Error al enviar mensaje' });
        }
    });

    // Marcar mensajes como leídos
    socket.on('message:read', async (data) => {
        try {
            const { fromUserId } = data || {};

            if (!isUuid(fromUserId)) return;

            // Verificar amistad
            const friendship = await query(
                `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
                [userId, fromUserId]
            );

            if (friendship.rows.length === 0) {
                return;
            }

            await query(
                `UPDATE messages
                 SET read_at = NOW()
                 WHERE sender_id = $1 AND receiver_id = $2 AND read_at IS NULL`,
                [fromUserId, userId]
            );

            // Notificar al remitente
            emitToUser(fromUserId, 'message:read', { fromUserId: userId });

        } catch (err) {
            console.error('Mark read socket error:', err);
        }
    });

    // Indicador de escritura (solo entre amigos y con límite de tasa)
    const handleTyping = (event) => async (data) => {
        try {
            const { toUserId } = data || {};

            if (!isUuid(toUserId) || toUserId === userId) return;
            if (!checkRateLimit(`typing:${userId}`, 10 * 1000, 30)) return;

            const friendship = await query(
                `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
                [userId, toUserId]
            );
            if (friendship.rows.length === 0) return;

            emitToUser(toUserId, event, { fromUserId: userId });
        } catch (err) {
            console.error('Typing socket error:', err);
        }
    };

    socket.on('typing:start', handleTyping('typing:start'));
    socket.on('typing:stop', handleTyping('typing:stop'));
}
