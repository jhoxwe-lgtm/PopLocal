import { query } from '../../config/db.js';
import { emitToUser, isUuid, checkRateLimit } from '../utils.js';
import {
    createMessage,
    publishMessage,
    markConversationRead
} from '../../services/messages.js';

export function handleMessages(socket) {
    const { userId } = socket.user;

    // Enviar mensaje
    socket.on('message:send', async (data, ack) => {
        const respond = typeof ack === 'function' ? ack : null;
        let clientMessageId = null;

        const fail = (error) => {
            const payload = { error };
            if (clientMessageId) payload.clientMessageId = clientMessageId;
            if (respond) respond({ ok: false, ...payload });
            else socket.emit('message:error', payload);
        };

        try {
            const payload = data || {};
            const { toUserId, content } = payload;
            const rawClientId = payload.clientMessageId;

            if (rawClientId !== undefined && rawClientId !== null) {
                if (!isUuid(rawClientId)) {
                    return fail('Identificador de mensaje inválido');
                }
                clientMessageId = rawClientId;
            }

            // Límite equivalente al de la API REST (30 mensajes/min)
            if (!checkRateLimit(`msg:${userId}`, 60 * 1000, 30)) {
                return fail('Demasiados mensajes. Espera un momento.');
            }

            if (!isUuid(toUserId)) {
                return fail('Destinatario inválido');
            }

            if (typeof content !== 'string' || content.trim().length === 0) {
                return fail('Mensaje vacío');
            }

            if (content.trim().length > 5000) {
                return fail('Mensaje demasiado largo');
            }

            if (toUserId === userId) {
                return fail('No puedes enviarte mensajes a ti mismo');
            }

            // Verificar amistad
            const friendship = await query(
                `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
                [userId, toUserId]
            );

            if (friendship.rows.length === 0) {
                return fail('Solo puedes enviar mensajes a amigos');
            }

            const { message: createdMessage, created } = await createMessage({
                senderId: userId,
                receiverId: toUserId,
                content,
                clientMessageId
            });

            const message = await publishMessage(createdMessage, created);

            if (respond) {
                respond({ ok: true, message, duplicate: !created });
            }
        } catch (err) {
            console.error('Send message socket error:', err);
            fail('Error al enviar mensaje');
        }
    });

    // Marcar mensajes como leídos (se sincroniza con todas las conexiones)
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

            await markConversationRead(userId, fromUserId);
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
