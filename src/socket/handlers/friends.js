import { query, transaction } from '../../config/db.js';
import { emitToUser, isUuid, checkRateLimit } from '../utils.js';

export function handleFriends(socket) {
    const { userId } = socket.user;

    // Enviar solicitud de amistad (via socket, alternativa a REST)
    socket.on('friend:request', async (data) => {
        try {
            const { toUserId } = data || {};

            // Límite equivalente al de la API REST (20 solicitudes/hora)
            if (!checkRateLimit(`friendreq:${userId}`, 60 * 60 * 1000, 20)) {
                return socket.emit('friend:error', { error: 'Demasiadas solicitudes de amistad. Espera un poco.' });
            }

            if (!isUuid(toUserId)) {
                return socket.emit('friend:error', { error: 'Usuario inválido' });
            }

            if (toUserId === userId) {
                return socket.emit('friend:error', { error: 'No puedes agregarte a ti mismo' });
            }

            // Verificar que el usuario existe
            const targetUser = await query(`SELECT id FROM users WHERE id = $1`, [toUserId]);
            if (targetUser.rows.length === 0) {
                return socket.emit('friend:error', { error: 'Usuario no encontrado' });
            }

            // Verificar amistad existente
            const existingFriendship = await query(
                `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
                [userId, toUserId]
            );
            if (existingFriendship.rows.length > 0) {
                return socket.emit('friend:error', { error: 'Ya son amigos' });
            }

            // Verificar solicitud existente
            const existingRequest = await query(
                `SELECT id, status FROM friend_requests
                 WHERE (from_user_id = $1 AND to_user_id = $2)
                    OR (from_user_id = $2 AND to_user_id = $1)`,
                [userId, toUserId]
            );

            if (existingRequest.rows.length > 0) {
                const req = existingRequest.rows[0];
                if (req.status === 'pending') {
                    return socket.emit('friend:error', {
                        error: req.from_user_id === userId ? 'Solicitud ya enviada' : 'Tienes una solicitud pendiente'
                    });
                }
                if (req.status === 'accepted') {
                    return socket.emit('friend:error', { error: 'Ya son amigos' });
                }
            }

            // Crear solicitud
            const result = await query(
                `INSERT INTO friend_requests (from_user_id, to_user_id)
                 VALUES ($1, $2)
                 RETURNING id, from_user_id, to_user_id, status, created_at`,
                [userId, toUserId]
            );

            const request = result.rows[0];

            // Confirmar al remitente en todas sus pestañas/dispositivos
            emitToUser(userId, 'friend:request_sent', { request });

            // Notificar al destinatario
            emitToUser(toUserId, 'friend:request_received', {
                request: {
                    ...request,
                    fromUser: { id: userId, username: socket.user.username, avatar_url: socket.user.avatar_url }
                }
            });

        } catch (err) {
            console.error('Friend request socket error:', err);
            socket.emit('friend:error', { error: 'Error al enviar solicitud' });
        }
    });

    // Aceptar solicitud
    socket.on('friend:accept', async (data) => {
        try {
            const { requestId } = data || {};

            if (!isUuid(requestId)) {
                return socket.emit('friend:error', { error: 'Solicitud no encontrada' });
            }

            // Transacción con bloqueo para evitar doble aceptación concurrente
            const request = await transaction(async (client) => {
                const requestResult = await client.query(
                    `SELECT * FROM friend_requests WHERE id = $1 AND to_user_id = $2 AND status = 'pending' FOR UPDATE`,
                    [requestId, userId]
                );
                if (requestResult.rows.length === 0) return null;
                const reqRow = requestResult.rows[0];

                await client.query(
                    `UPDATE friend_requests SET status = 'accepted', responded_at = NOW() WHERE id = $1 AND status = 'pending'`,
                    [requestId]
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
                return socket.emit('friend:error', { error: 'Solicitud no encontrada' });
            }

            // Obtener info de usuarios
            const [fromUser, toUser] = await Promise.all([
                query(`SELECT id, username, avatar_url, is_online FROM users WHERE id = $1`, [request.from_user_id]),
                query(`SELECT id, username, avatar_url, is_online FROM users WHERE id = $1`, [request.to_user_id])
            ]);

            // Notificar a ambos
            emitToUser(request.from_user_id, 'friend:request_accepted', {
                friendship: {
                    userId: request.to_user_id,
                    friendId: request.to_user_id,
                    friendUsername: toUser.rows[0].username,
                    friendAvatar: toUser.rows[0].avatar_url,
                    is_online: toUser.rows[0].is_online ?? true
                }
            });

            emitToUser(userId, 'friend:request_accepted', {
                friendship: {
                    userId: userId,
                    friendId: request.from_user_id,
                    friendUsername: fromUser.rows[0].username,
                    friendAvatar: fromUser.rows[0].avatar_url,
                    is_online: fromUser.rows[0].is_online ?? true
                }
            });

        } catch (err) {
            console.error('Accept friend socket error:', err);
            socket.emit('friend:error', { error: 'Error al aceptar solicitud' });
        }
    });

    // Rechazar solicitud
    socket.on('friend:reject', async (data) => {
        try {
            const { requestId } = data || {};

            if (!isUuid(requestId)) {
                return socket.emit('friend:error', { error: 'Solicitud no encontrada' });
            }

            const result = await query(
                `UPDATE friend_requests
                 SET status = 'rejected', responded_at = NOW()
                 WHERE id = $1 AND to_user_id = $2 AND status = 'pending'
                 RETURNING from_user_id`,
                [requestId, userId]
            );

            if (result.rows.length === 0) {
                return socket.emit('friend:error', { error: 'Solicitud no encontrada' });
            }

            // Notificar al remitente (incluye quién rechazó para actualizar sus pestañas)
            emitToUser(result.rows[0].from_user_id, 'friend:request_rejected', {
                requestId,
                byUserId: userId
            });

            emitToUser(userId, 'friend:request_rejected', { requestId });

        } catch (err) {
            console.error('Reject friend socket error:', err);
            socket.emit('friend:error', { error: 'Error al rechazar solicitud' });
        }
    });

    // Eliminar amigo
    socket.on('friend:remove', async (data) => {
        try {
            const { friendId } = data || {};

            if (!isUuid(friendId)) {
                return socket.emit('friend:error', { error: 'No son amigos' });
            }

            const friendship = await query(
                `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
                [userId, friendId]
            );

            if (friendship.rows.length === 0) {
                return socket.emit('friend:error', { error: 'No son amigos' });
            }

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
            emitToUser(friendId, 'friend:removed', { friendId: userId });
            emitToUser(userId, 'friend:removed', { friendId });

        } catch (err) {
            console.error('Remove friend socket error:', err);
            socket.emit('friend:error', { error: 'Error al eliminar amigo' });
        }
    });
}
