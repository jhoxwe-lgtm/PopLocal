// ============================================
// Servicio de mensajes: creación idempotente, entrega,
// lectura y vista general de conversaciones.
// ============================================
import { query } from '../config/db.js';
import { emitToUser, hasConnectedUser } from '../socket/utils.js';

export const MESSAGE_COLUMNS = `
    id, sender_id, receiver_id, content, read_at, delivered_at,
    client_message_id, created_at
`;

// Crea un mensaje de forma idempotente si el cliente envía clientMessageId.
// Devuelve { message, created } (created=false si era un reintento duplicado).
export async function createMessage({ senderId, receiverId, content, clientMessageId = null }) {
    const trimmed = content.trim();

    if (clientMessageId) {
        const inserted = await query(
            `INSERT INTO messages (sender_id, receiver_id, content, client_message_id)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (sender_id, client_message_id) WHERE client_message_id IS NOT NULL
             DO NOTHING
             RETURNING ${MESSAGE_COLUMNS}`,
            [senderId, receiverId, trimmed, clientMessageId]
        );

        if (inserted.rows.length > 0) {
            return { message: inserted.rows[0], created: true };
        }

        // Ya existía: devolver el mensaje original sin duplicarlo
        const existing = await query(
            `SELECT ${MESSAGE_COLUMNS}
             FROM messages
             WHERE sender_id = $1 AND client_message_id = $2`,
            [senderId, clientMessageId]
        );

        if (existing.rows.length > 0) {
            return { message: existing.rows[0], created: false };
        }
    }

    const inserted = await query(
        `INSERT INTO messages (sender_id, receiver_id, content)
         VALUES ($1, $2, $3)
         RETURNING ${MESSAGE_COLUMNS}`,
        [senderId, receiverId, trimmed]
    );
    return { message: inserted.rows[0], created: true };
}

// Publica un mensaje recién creado (o confirma un reintento) a través de
// Socket.io. Marca delivered_at si el destinatario tiene conexiones activas.
export async function publishMessage(message, created = true) {
    let finalMessage = message;
    const senderId = message.sender_id;
    const receiverId = message.receiver_id;

    if (!created) {
        // Reintento idempotente: solo confirmar al remitente, sin re-notificar
        // al destinatario ni duplicar contadores.
        emitToUser(senderId, 'message:sent', {
            message: finalMessage,
            clientMessageId: finalMessage.client_message_id
        });
        return finalMessage;
    }

    if (hasConnectedUser(receiverId) && !finalMessage.delivered_at) {
        const delivered = await query(
            `UPDATE messages
             SET delivered_at = NOW()
             WHERE id = $1 AND delivered_at IS NULL
             RETURNING delivered_at`,
            [finalMessage.id]
        );
        if (delivered.rows[0]?.delivered_at) {
            finalMessage = { ...finalMessage, delivered_at: delivered.rows[0].delivered_at };
        }
    }

    // El destinatario recibe el mensaje (todas sus pestañas/dispositivos)
    emitToUser(receiverId, 'message:new', { message: finalMessage });

    // El remitente recibe confirmación en todas sus pestañas/dispositivos
    emitToUser(senderId, 'message:sent', {
        message: finalMessage,
        clientMessageId: finalMessage.client_message_id
    });

    return finalMessage;
}

// Marca como leídos los mensajes de friendId dirigidos al lector y sincroniza
// la lectura con todas las conexiones de ambas partes.
export async function markConversationRead(readerId, friendId) {
    const result = await query(
        `UPDATE messages
         SET read_at = NOW(),
             delivered_at = COALESCE(delivered_at, NOW())
         WHERE sender_id = $1 AND receiver_id = $2 AND read_at IS NULL
         RETURNING id, read_at`,
        [friendId, readerId]
    );

    if (result.rows.length === 0) {
        return { updated: 0, readAt: null, messageIds: [] };
    }

    const readAt = result.rows[0].read_at;
    const messageIds = result.rows.map(r => r.id);

    // Avisar al remitente de que sus mensajes fueron leídos
    emitToUser(friendId, 'message:read', {
        fromUserId: readerId,
        readAt,
        messageIds
    });

    // Sincronizar el contador a cero en todas las pestañas/dispositivos del lector
    emitToUser(readerId, 'unread:update', {
        friendId,
        unreadCount: 0,
        readAt
    });

    return { updated: result.rows.length, readAt, messageIds };
}

// Al conectar un usuario, marcar como entregados los mensajes pendientes y
// avisar a los remitentes para que actualicen sus estados de envío.
export async function markPendingDelivered(userId) {
    const result = await query(
        `UPDATE messages
         SET delivered_at = NOW()
         WHERE receiver_id = $1 AND delivered_at IS NULL
         RETURNING id, sender_id, delivered_at`,
        [userId]
    );

    if (result.rows.length === 0) return 0;

    const bySender = new Map();
    for (const row of result.rows) {
        const entry = bySender.get(row.sender_id) || {
            deliveredAt: row.delivered_at,
            messageIds: []
        };
        entry.messageIds.push(row.id);
        bySender.set(row.sender_id, entry);
    }

    for (const [senderId, entry] of bySender) {
        emitToUser(senderId, 'message:delivered', {
            fromUserId: userId,
            deliveredAt: entry.deliveredAt,
            messageIds: entry.messageIds
        });
    }

    return result.rows.length;
}

// Devuelve la vista general de conversaciones del usuario: último mensaje
// real, no leídos por amigo y orden por actividad más reciente.
export async function getConversationsOverview(userId) {
    const result = await query(
        `SELECT
            u.id,
            u.username,
            u.avatar_url,
            u.is_online,
            u.last_seen,
            f.created_at AS friendship_since,
            lm.id AS last_message_id,
            lm.sender_id AS last_message_sender_id,
            lm.receiver_id AS last_message_receiver_id,
            lm.content AS last_message_content,
            lm.read_at AS last_message_read_at,
            lm.delivered_at AS last_message_delivered_at,
            lm.client_message_id AS last_message_client_id,
            lm.created_at AS last_message_at,
            COALESCE(uc.unread_count, 0) AS unread_count
         FROM friendships f
         JOIN users u ON u.id = f.friend_id
         LEFT JOIN LATERAL (
            SELECT id, sender_id, receiver_id, content, read_at, delivered_at,
                   client_message_id, created_at
            FROM messages m
            WHERE (m.sender_id = f.user_id AND m.receiver_id = f.friend_id)
               OR (m.sender_id = f.friend_id AND m.receiver_id = f.user_id)
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT 1
         ) lm ON TRUE
         LEFT JOIN LATERAL (
            SELECT COUNT(*)::int AS unread_count
            FROM messages m
            WHERE m.sender_id = f.friend_id
              AND m.receiver_id = f.user_id
              AND m.read_at IS NULL
         ) uc ON TRUE
         WHERE f.user_id = $1
         ORDER BY lm.created_at DESC NULLS LAST, u.username ASC`,
        [userId]
    );

    const conversations = result.rows.map(row => ({
        friend: {
            id: row.id,
            username: row.username,
            avatar_url: row.avatar_url,
            is_online: row.is_online,
            last_seen: row.last_seen,
            friendship_since: row.friendship_since
        },
        unreadCount: row.unread_count,
        lastMessage: row.last_message_id
            ? {
                id: row.last_message_id,
                sender_id: row.last_message_sender_id,
                receiver_id: row.last_message_receiver_id,
                content: row.last_message_content,
                read_at: row.last_message_read_at,
                delivered_at: row.last_message_delivered_at,
                client_message_id: row.last_message_client_id,
                created_at: row.last_message_at
            }
            : null
    }));

    return {
        conversations,
        totalUnread: conversations.reduce((sum, c) => sum + c.unreadCount, 0)
    };
}
