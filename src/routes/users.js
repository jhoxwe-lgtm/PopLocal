import express from 'express';
import { query } from '../config/db.js';
import { validationMiddleware, schemas } from '../middleware/validation.js';
import { getIO } from '../socket/utils.js';

const router = express.Router();

// GET /api/users - Listar usuarios (paginado, excluyendo a uno mismo)
router.get('/', validationMiddleware(schemas.listUsers), async (req, res) => {
    try {
        const { limit, offset } = req.validated.query;
        const currentUserId = req.user.id;

        const result = await query(
            `SELECT id, username, avatar_url, is_online, last_seen, created_at
             FROM users
             WHERE id != $1
             ORDER BY is_online DESC, username ASC
             LIMIT $2 OFFSET $3`,
            [currentUserId, limit, offset]
        );

        // Obtener estado de amistad para cada usuario
        const userIds = result.rows.map(u => u.id);
        let friendshipStatus = {};

        if (userIds.length > 0) {
            // Solicitudes enviadas por mí
            const sentReqs = await query(
                `SELECT to_user_id FROM friend_requests
                 WHERE from_user_id = $1 AND status = 'pending'
                 AND to_user_id = ANY($2)`,
                [currentUserId, userIds]
            );

            // Solicitudes recibidas por mí
            const receivedReqs = await query(
                `SELECT from_user_id, id as request_id FROM friend_requests
                 WHERE to_user_id = $1 AND status = 'pending'
                 AND from_user_id = ANY($2)`,
                [currentUserId, userIds]
            );

            // Amistades confirmadas
            const friendships = await query(
                `SELECT friend_id FROM friendships WHERE user_id = $1 AND friend_id = ANY($2)`,
                [currentUserId, userIds]
            );

            friendshipStatus = result.rows.reduce((acc, user) => {
                acc[user.id] = {
                    isFriend: friendships.rows.some(f => f.friend_id === user.id),
                    requestSent: sentReqs.rows.some(r => r.to_user_id === user.id),
                    requestReceived: receivedReqs.rows.find(r => r.from_user_id === user.id)?.request_id || null
                };
                return acc;
            }, {});
        }

        const usersWithStatus = result.rows.map(user => ({
            ...user,
            friendship: friendshipStatus[user.id] || { isFriend: false, requestSent: false, requestReceived: null }
        }));

        res.json({ users: usersWithStatus });
    } catch (err) {
        console.error('List users error:', err);
        res.status(500).json({ error: 'Error al listar usuarios' });
    }
});

// GET /api/users/search?q= - Buscar usuarios
router.get('/search', validationMiddleware(schemas.searchUsers), async (req, res) => {
    try {
        const { q, limit = 20, offset = 0 } = req.validated.query;
        const currentUserId = req.user.id;

        // Escapar comodines de ILIKE para que la búsqueda no actúe como comodín libre
        const escaped = q.toLowerCase().replace(/[\\%_]/g, '\\$&');
        const searchTerm = `%${escaped}%`;

        const result = await query(
            `SELECT id, username, avatar_url, is_online, last_seen
             FROM users
             WHERE id != $1
               AND username ILIKE $2
             ORDER BY
                CASE WHEN username ILIKE $3 THEN 0 ELSE 1 END,
                username ASC
             LIMIT $4 OFFSET $5`,
            [currentUserId, searchTerm, `${escaped}%`, limit, offset]
        );

        // Verificar estado de amistad (igual que en listado)
        const userIds = result.rows.map(u => u.id);
        let friendshipStatus = {};

        if (userIds.length > 0) {
            const [sentReqs, receivedReqs, friendships] = await Promise.all([
                query(`SELECT to_user_id FROM friend_requests WHERE from_user_id = $1 AND status = 'pending' AND to_user_id = ANY($2)`, [currentUserId, userIds]),
                query(`SELECT from_user_id, id as request_id FROM friend_requests WHERE to_user_id = $1 AND status = 'pending' AND from_user_id = ANY($2)`, [currentUserId, userIds]),
                query(`SELECT friend_id FROM friendships WHERE user_id = $1 AND friend_id = ANY($2)`, [currentUserId, userIds])
            ]);

            friendshipStatus = result.rows.reduce((acc, user) => {
                acc[user.id] = {
                    isFriend: friendships.rows.some(f => f.friend_id === user.id),
                    requestSent: sentReqs.rows.some(r => r.to_user_id === user.id),
                    requestReceived: receivedReqs.rows.find(r => r.from_user_id === user.id)?.request_id || null
                };
                return acc;
            }, {});
        }

        const usersWithStatus = result.rows.map(user => ({
            ...user,
            friendship: friendshipStatus[user.id] || { isFriend: false, requestSent: false, requestReceived: null }
        }));

        res.json({ users: usersWithStatus });
    } catch (err) {
        console.error('Search users error:', err);
        res.status(500).json({ error: 'Error al buscar usuarios' });
    }
});

// GET /api/users/:id - Obtener perfil de un usuario
router.get('/:id', validationMiddleware(schemas.userParams), async (req, res) => {
    try {
        const { id } = req.validated.params;

        const result = await query(
            `SELECT id, username, avatar_url, is_online, last_seen, created_at
             FROM users WHERE id = $1`,
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Usuario no encontrado' });
        }

        const user = result.rows[0];

        // Verificar si son amigos
        const friendship = await query(
            `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
            [req.user.id, id]
        );

        res.json({
            user: {
                ...user,
                isFriend: friendship.rows.length > 0,
                isSelf: user.id === req.user.id
            }
        });
    } catch (err) {
        console.error('Get user error:', err);
        res.status(500).json({ error: 'Error al obtener usuario' });
    }
});

// PUT /api/users/me - Actualizar perfil propio
router.put('/me', validationMiddleware(schemas.updateProfile), async (req, res) => {
    try {
        const { username, avatar_url } = req.validated.body;
        const userId = req.user.id;

        // Si cambia username, verificar disponibilidad
        if (username && username !== req.user.username) {
            const existing = await query(`SELECT id FROM users WHERE username = $1 AND id != $2`, [username, userId]);
            if (existing.rows.length > 0) {
                return res.status(409).json({ error: 'Usuario ya existe', field: 'username' });
            }
        }

        const updates = [];
        const values = [];
        let paramIndex = 1;

        if (username) {
            updates.push(`username = $${paramIndex++}`);
            values.push(username);
        }
        if (avatar_url !== undefined) {
            updates.push(`avatar_url = $${paramIndex++}`);
            values.push(avatar_url);
        }

        if (updates.length === 0) {
            return res.status(400).json({ error: 'No hay cambios' });
        }

        values.push(userId);
        const result = await query(
            `UPDATE users SET ${updates.join(', ')} WHERE id = $${paramIndex}
             RETURNING id, username, email, avatar_url`,
            values
        );

        // Sincronizar cambios de perfil en todas las pestañas/dispositivos
        const io = getIO();
        if (io) {
            io.emit('user:updated', { user: result.rows[0] });
        }

        res.json({ user: result.rows[0] });
    } catch (err) {
        console.error('Update profile error:', err);
        res.status(500).json({ error: 'Error al actualizar perfil' });
    }
});

export default router;