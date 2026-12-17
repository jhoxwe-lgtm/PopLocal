import express from 'express';
import { query, transaction } from '../config/db.js';
import { validationMiddleware, schemas } from '../middleware/validation.js';
import { friendRequestLimiter } from '../middleware/rateLimit.js';
import { getIO } from '../socket/utils.js';

const router = express.Router();

// POST /api/friends/request/:userId - Enviar solicitud de amistad
router.post('/request/:userId', friendRequestLimiter, validationMiddleware(schemas.sendFriendRequest), async (req, res) => {
    try {
        const { userId } = req.validated.params;
        const fromUserId = req.user.id;

        if (userId === fromUserId) {
            return res.status(400).json({ error: 'No puedes agregarte a ti mismo' });
        }

        // Verificar que el usuario destino existe
        const targetUser = await query(`SELECT id, username FROM users WHERE id = $1`, [userId]);
        if (targetUser.rows.length === 0) {
            return res.status(404).json({ error: 'Usuario no encontrado' });
        }

        // Verificar si ya son amigos
        const existingFriendship = await query(
            `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
            [fromUserId, userId]
        );
        if (existingFriendship.rows.length > 0) {
            return res.status(409).json({ error: 'Ya son amigos' });
        }

        // Verificar solicitud existente
        const existingRequest = await query(
            `SELECT id, status FROM friend_requests
             WHERE (from_user_id = $1 AND to_user_id = $2)
                OR (from_user_id = $2 AND to_user_id = $1)`,
            [fromUserId, userId]
        );

        if (existingRequest.rows.length > 0) {
            const req = existingRequest.rows[0];
            if (req.status === 'pending') {
                return res.status(409).json({
                    error: req.from_user_id === fromUserId ? 'Solicitud ya enviada' : 'Tienes una solicitud pendiente de este usuario',
                    requestId: req.id
                });
            }
            if (req.status === 'accepted') {
                return res.status(409).json({ error: 'Ya son amigos' });
            }
            // Si fue rechazada, permitir nueva
        }

        // Crear solicitud
        const result = await query(
            `INSERT INTO friend_requests (from_user_id, to_user_id)
             VALUES ($1, $2)
             RETURNING id, from_user_id, to_user_id, status, created_at`,
            [fromUserId, userId]
        );

        const request = result.rows[0];

        // Notificar via Socket.io al destinatario
        const io = getIO();
        if (io) {
            io.to(`user:${userId}`).emit('friend:request_received', {
                request: {
                    ...request,
                    fromUser: { id: req.user.id, username: req.user.username, avatar_url: req.user.avatar_url }
                }
            });
        }

        res.status(201).json({ request });
    } catch (err) {
        console.error('Send friend request error:', err);
        res.status(500).json({ error: 'Error al enviar solicitud' });
    }
});

// GET /api/friends/requests - Solicitudes recibidas pendientes
router.get('/requests', async (req, res) => {
    try {
        const userId = req.user.id;

        const result = await query(
            `SELECT fr.id, fr.from_user_id, fr.status, fr.created_at,
                    u.username, u.avatar_url, u.is_online, u.last_seen
             FROM friend_requests fr
             JOIN users u ON u.id = fr.from_user_id
             WHERE fr.to_user_id = $1 AND fr.status = 'pending'
             ORDER BY fr.created_at DESC`,
            [userId]
        );

        res.json({ requests: result.rows });
    } catch (err) {
        console.error('Get friend requests error:', err);
        res.status(500).json({ error: 'Error al obtener solicitudes' });
    }
});

// PUT /api/friends/request/:id/accept - Aceptar solicitud
router.put('/request/:id/accept', validationMiddleware(schemas.respondFriendRequest), async (req, res) => {
    try {
        const { id } = req.validated.params;
        const userId = req.user.id;

        // Transacción con bloqueo: verificar, actualizar y crear amistades de forma atómica
        const request = await transaction(async (client) => {
            const requestResult = await client.query(
                `SELECT * FROM friend_requests WHERE id = $1 AND to_user_id = $2 AND status = 'pending' FOR UPDATE`,
                [id, userId]
            );
            if (requestResult.rows.length === 0) return null;
            const reqRow = requestResult.rows[0];

            await client.query(
                `UPDATE friend_requests SET status = 'accepted', responded_at = NOW() WHERE id = $1 AND status = 'pending'`,
                [id]
            );
            await client.query(
                `INSERT INTO friendships (user_id, friend_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
                [reqRow.from_user_id, reqRow.to_user_id]
            );
            await client.query(
                `INSERT INTO friendships (user_id, friend_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
                [reqRow.to_user_id, reqRow.from_user_id]
            );
            return reqRow;
        });

        if (!request) {
            return res.status(404).json({ error: 'Solicitud no encontrada' });
        }

        // Obtener info del nuevo amigo (el que envió la solicitud)
        const friendInfo = await query(
            `SELECT id, username, avatar_url, is_online FROM users WHERE id = $1`,
            [request.from_user_id]
        );
        const friend = friendInfo.rows[0];

        // Notificar via Socket.io a ambos usuarios
        const io = getIO();
        if (io) {
            // Al que envió la solicitud (ahora es amigo del que aceptó)
            io.to(`user:${request.from_user_id}`).emit('friend:request_accepted', {
                friendship: {
                    userId: request.to_user_id,
                    friendId: request.to_user_id,
                    friendUsername: req.user.username,
                    friendAvatar: req.user.avatar_url,
                    is_online: !!req.user.is_online
                }
            });

            // Al que aceptó (confirmación con datos del nuevo amigo)
            io.to(`user:${userId}`).emit('friend:request_accepted', {
                friendship: {
                    userId: userId,
                    friendId: request.from_user_id,
                    friendUsername: friend.username,
                    friendAvatar: friend.avatar_url,
                    is_online: friend.is_online
                }
            });
        }

        res.json({
            message: 'Solicitud aceptada',
            friendship: {
                friend
            }
        });
    } catch (err) {
        console.error('Accept friend request error:', err);
        res.status(500).json({ error: 'Error al aceptar solicitud' });
    }
});

// PUT /api/friends/request/:id/reject - Rechazar solicitud
router.put('/request/:id/reject', validationMiddleware(schemas.respondFriendRequest), async (req, res) => {
    try {
        const { id } = req.validated.params;
        const userId = req.user.id;

        const result = await query(
            `UPDATE friend_requests
             SET status = 'rejected', responded_at = NOW()
             WHERE id = $1 AND to_user_id = $2 AND status = 'pending'
             RETURNING from_user_id`,
            [id, userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Solicitud no encontrada' });
        }

        // Notificar al que envió la solicitud (y sincronizar sus pestañas)
        const io = getIO();
        if (io) {
            io.to(`user:${result.rows[0].from_user_id}`).emit('friend:request_rejected', {
                requestId: id,
                byUserId: userId
            });
        }

        res.json({ message: 'Solicitud rechazada' });
    } catch (err) {
        console.error('Reject friend request error:', err);
        res.status(500).json({ error: 'Error al rechazar solicitud' });
    }
});

// GET /api/friends - Lista de amigos
router.get('/', async (req, res) => {
    try {
        const userId = req.user.id;

        const result = await query(
            `SELECT u.id, u.username, u.avatar_url, u.is_online, u.last_seen, f.created_at as friendship_since
             FROM friendships f
             JOIN users u ON u.id = f.friend_id
             WHERE f.user_id = $1
             ORDER BY u.is_online DESC, u.username ASC`,
            [userId]
        );

        res.json({ friends: result.rows });
    } catch (err) {
        console.error('Get friends error:', err);
        res.status(500).json({ error: 'Error al obtener amigos' });
    }
});

// DELETE /api/friends/:friendId - Eliminar amigo
router.delete('/:friendId', validationMiddleware(schemas.friendParams), async (req, res) => {
    try {
        const { friendId } = req.validated.params;
        const userId = req.user.id;

        // Verificar que son amigos
        const friendship = await query(
            `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
            [userId, friendId]
        );

        if (friendship.rows.length === 0) {
            return res.status(404).json({ error: 'No son amigos' });
        }

        // Eliminar amistad en ambas direcciones
        await transaction(async (client) => {
            await client.query(
                `DELETE FROM friendships WHERE user_id = $1 AND friend_id = $2`,
                [userId, friendId]
            );
            await client.query(
                `DELETE FROM friendships WHERE user_id = $1 AND friend_id = $2`,
                [friendId, userId]
            );
        });

        // Notificar al otro usuario y sincronizar las demás pestañas propias
        const io = getIO();
        if (io) {
            io.to(`user:${friendId}`).emit('friend:removed', { friendId: userId });
            io.to(`user:${userId}`).emit('friend:removed', { friendId });
        }

        res.json({ message: 'Amigo eliminado' });
    } catch (err) {
        console.error('Remove friend error:', err);
        res.status(500).json({ error: 'Error al eliminar amigo' });
    }
});

export default router;