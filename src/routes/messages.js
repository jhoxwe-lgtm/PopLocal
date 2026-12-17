import express from 'express';
import { query } from '../config/db.js';
import { validationMiddleware, schemas } from '../middleware/validation.js';
import { messageLimiter } from '../middleware/rateLimit.js';
import {
    createMessage,
    publishMessage,
    markConversationRead,
    getConversationsOverview,
    MESSAGE_COLUMNS
} from '../services/messages.js';

const router = express.Router();

// GET /api/messages/unread/count - Contar mensajes no leídos totales
// (debe declararse antes de /:friendId para que no la capture esa ruta)
router.get('/unread/count', async (req, res) => {
    try {
        const userId = req.user.id;

        const result = await query(
            `SELECT COUNT(*) as count
             FROM messages
             WHERE receiver_id = $1 AND read_at IS NULL`,
            [userId]
        );

        res.json({ count: parseInt(result.rows[0].count) });
    } catch (err) {
        console.error('Unread count error:', err);
        res.status(500).json({ error: 'Error al contar no leídos' });
    }
});

// GET /api/messages/conversations - Último mensaje y no leídos por amigo
// (ordenado en PostgreSQL por actividad más reciente)
router.get('/conversations', async (req, res) => {
    try {
        const data = await getConversationsOverview(req.user.id);
        res.json(data);
    } catch (err) {
        console.error('Conversations overview error:', err);
        res.status(500).json({ error: 'Error al obtener conversaciones' });
    }
});

// GET /api/messages/:friendId - Historial de mensajes con un amigo
// Paginación por cursor: before = id del mensaje más antiguo visible
router.get('/:friendId', validationMiddleware(schemas.getMessages), async (req, res) => {
    try {
        const { friendId } = req.validated.params;
        const { limit = 50, before } = req.validated.query;
        const userId = req.user.id;

        // Verificar que son amigos
        const friendship = await query(
            `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
            [userId, friendId]
        );

        if (friendship.rows.length === 0) {
            return res.status(403).json({ error: 'No son amigos' });
        }

        let cursor = null;
        if (before) {
            const cursorResult = await query(
                `SELECT created_at, id
                 FROM messages
                 WHERE id = $1
                   AND ((sender_id = $2 AND receiver_id = $3)
                     OR (sender_id = $3 AND receiver_id = $2))`,
                [before, userId, friendId]
            );
            if (cursorResult.rows.length === 0) {
                return res.status(400).json({ error: 'Cursor de paginación inválido' });
            }
            cursor = cursorResult.rows[0];
        }

        // Marcar como leídos los mensajes recibidos ANTES de leerlos,
        // para que el historial devuelto ya refleje read_at actualizado.
        // También sincroniza el estado con el remitente y las demás pestañas.
        await markConversationRead(userId, friendId);

        const params = [userId, friendId];
        let cursorClause = '';
        if (cursor) {
            cursorClause = ` AND (created_at, id) < ($3, $4)`;
            params.push(cursor.created_at, cursor.id);
        }

        const result = await query(
            `SELECT ${MESSAGE_COLUMNS}
             FROM messages
             WHERE ((sender_id = $1 AND receiver_id = $2)
                 OR (sender_id = $2 AND receiver_id = $1))
             ${cursorClause}
             ORDER BY created_at DESC, id DESC
             LIMIT $${params.length + 1}`,
            [...params, limit + 1]
        );

        const hasMore = result.rows.length > limit;
        const page = result.rows.slice(0, limit).reverse();
        const nextCursor = hasMore && page.length > 0 ? page[0].id : null;

        // Devolver en orden cronológico (más antiguos primero)
        res.json({ messages: page, hasMore, nextCursor });
    } catch (err) {
        console.error('Get messages error:', err);
        res.status(500).json({ error: 'Error al obtener mensajes' });
    }
});

// POST /api/messages - Enviar mensaje (también se puede hacer via Socket.io)
router.post('/', messageLimiter, validationMiddleware(schemas.sendMessage), async (req, res) => {
    try {
        const { receiverId, content, clientMessageId } = req.validated.body;
        const senderId = req.user.id;

        if (receiverId === senderId) {
            return res.status(400).json({ error: 'No puedes enviarte mensajes a ti mismo' });
        }

        // Verificar amistad
        const friendship = await query(
            `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
            [senderId, receiverId]
        );

        if (friendship.rows.length === 0) {
            return res.status(403).json({ error: 'Solo puedes enviar mensajes a amigos' });
        }

        const { message: createdMessage, created } = await createMessage({
            senderId,
            receiverId,
            content,
            clientMessageId
        });

        const message = await publishMessage(createdMessage, created);

        if (!created) {
            return res.status(200).json({ message, duplicate: true });
        }
        res.status(201).json({ message });
    } catch (err) {
        if (err?.code === '23505') {
            return res.status(409).json({ error: 'Mensaje duplicado' });
        }
        console.error('Send message error:', err);
        res.status(500).json({ error: 'Error al enviar mensaje' });
    }
});

// PUT /api/messages/read/:friendId - Marcar mensajes como leídos
router.put('/read/:friendId', validationMiddleware(schemas.friendParams), async (req, res) => {
    try {
        const { friendId } = req.validated.params;
        const userId = req.user.id;

        // Verificar amistad
        const friendship = await query(
            `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
            [userId, friendId]
        );

        if (friendship.rows.length === 0) {
            return res.status(403).json({ error: 'No son amigos' });
        }

        await markConversationRead(userId, friendId);

        res.json({ message: 'Mensajes marcados como leídos' });
    } catch (err) {
        console.error('Mark read error:', err);
        res.status(500).json({ error: 'Error al marcar como leídos' });
    }
});

export default router;