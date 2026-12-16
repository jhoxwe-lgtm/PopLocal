import express from 'express';
import { query } from '../config/db.js';
import { validationMiddleware, schemas } from '../middleware/validation.js';
import { messageLimiter } from '../middleware/rateLimit.js';
import { getIO } from '../socket/utils.js';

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

// GET /api/messages/:friendId - Historial de mensajes con un amigo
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

        let whereClause = `
            WHERE (sender_id = $1 AND receiver_id = $2)
               OR (sender_id = $2 AND receiver_id = $1)
        `;
        const params = [userId, friendId];

        if (before) {
            whereClause += ` AND created_at < (SELECT created_at FROM messages WHERE id = $3)`;
            params.push(before);
        }

        // Marcar como leídos los mensajes recibidos ANTES de leerlos,
        // para que el historial devuelto ya refleje read_at actualizado
        await query(
            `UPDATE messages
             SET read_at = NOW()
             WHERE sender_id = $1 AND receiver_id = $2 AND read_at IS NULL`,
            [friendId, userId]
        );

        // Notificar al remitente que fueron leídos
        const io = getIO();
        if (io) {
            io.to(`user:${friendId}`).emit('message:read', { fromUserId: userId });
        }

        const result = await query(
            `SELECT id, sender_id, receiver_id, content, read_at, created_at
             FROM messages
             ${whereClause}
             ORDER BY created_at DESC
             LIMIT $${params.length + 1}`,
            [...params, limit]
        );

        // Devolver en orden cronológico (más antiguos primero)
        res.json({ messages: result.rows.reverse() });
    } catch (err) {
        console.error('Get messages error:', err);
        res.status(500).json({ error: 'Error al obtener mensajes' });
    }
});

// POST /api/messages - Enviar mensaje (también se puede hacer via Socket.io)
router.post('/', messageLimiter, validationMiddleware(schemas.sendMessage), async (req, res) => {
    try {
        const { receiverId, content } = req.validated.body;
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

        // Crear mensaje
        const result = await query(
            `INSERT INTO messages (sender_id, receiver_id, content)
             VALUES ($1, $2, $3)
             RETURNING id, sender_id, receiver_id, content, read_at, created_at`,
            [senderId, receiverId, content]
        );

        const message = result.rows[0];

        // Enviar via Socket.io al destinatario si está online
        const io = getIO();
        if (io) {
            io.to(`user:${receiverId}`).emit('message:new', { message });
        }

        res.status(201).json({ message });
    } catch (err) {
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

        await query(
            `UPDATE messages
             SET read_at = NOW()
             WHERE sender_id = $1 AND receiver_id = $2 AND read_at IS NULL`,
            [friendId, userId]
        );

        // Notificar al remitente
        const io = getIO();
        if (io) {
            io.to(`user:${friendId}`).emit('message:read', { fromUserId: userId });
        }

        res.json({ message: 'Mensajes marcados como leídos' });
    } catch (err) {
        console.error('Mark read error:', err);
        res.status(500).json({ error: 'Error al marcar como leídos' });
    }
});

export default router;