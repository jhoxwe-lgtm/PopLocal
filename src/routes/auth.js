import express from 'express';
import bcrypt from 'bcryptjs';
import { query } from '../config/db.js';
import { createSession, revokeSession, authMiddleware, optionalAuth } from '../middleware/auth.js';
import { validationMiddleware, schemas } from '../middleware/validation.js';
import { authLimiter } from '../middleware/rateLimit.js';
import { disconnectUserSockets } from '../socket/index.js';
import { env } from '../config/env.js';

const router = express.Router();

// Hash ficticio para igualar el tiempo de respuesta cuando el email no existe
const DUMMY_HASH = '$2a$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewdBPj/RK.PZvO.S';

// POST /api/auth/register
router.post('/register', authLimiter, validationMiddleware(schemas.register), async (req, res) => {
    try {
        const { username, email, password } = req.validated.body;

        // Verificar si ya existe
        const existing = await query(
            `SELECT id FROM users WHERE email = $1 OR username = $2`,
            [email, username]
        );

        if (existing.rows.length > 0) {
            // No revelar si existe el email o el usuario
            return res.status(409).json({ error: 'Usuario o email no disponible' });
        }

        // Hash contraseña
        const passwordHash = await bcrypt.hash(password, 12);

        // Crear usuario
        const result = await query(
            `INSERT INTO users (username, email, password_hash)
             VALUES ($1, $2, $3)
             RETURNING id, username, email, created_at`,
            [username, email, passwordHash]
        );

        const user = result.rows[0];

        // Crear sesión
        await createSession(user.id, res);

        res.status(201).json({
            message: 'Usuario creado correctamente',
            user: {
                id: user.id,
                username: user.username,
                email: user.email
            }
        });
    } catch (err) {
        console.error('Register error:', err);
        res.status(500).json({ error: 'Error al registrar usuario' });
    }
});

// POST /api/auth/login
router.post('/login', authLimiter, validationMiddleware(schemas.login), async (req, res) => {
    try {
        const { email, password } = req.validated.body;

        // Buscar usuario
        const result = await query(
            `SELECT id, username, email, password_hash, is_online
             FROM users WHERE email = $1`,
            [email]
        );

        if (result.rows.length === 0) {
            // Comparación ficticia para no filtrar por tiempo si el email existe
            await bcrypt.compare(password, DUMMY_HASH);
            return res.status(401).json({ error: 'Credenciales inválidas' });
        }

        const user = result.rows[0];

        // Verificar contraseña
        const valid = await bcrypt.compare(password, user.password_hash);
        if (!valid) {
            return res.status(401).json({ error: 'Credenciales inválidas' });
        }

        // Actualizar estado online
        await query(
            `UPDATE users SET is_online = TRUE, last_seen = NOW() WHERE id = $1`,
            [user.id]
        );

        // Crear sesión
        await createSession(user.id, res);

        res.json({
            message: 'Login exitoso',
            user: {
                id: user.id,
                username: user.username,
                email: user.email,
                isOnline: true
            }
        });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'Error al iniciar sesión' });
    }
});

// POST /api/auth/logout
router.post('/logout', optionalAuth, async (req, res) => {
    try {
        const token = req.cookies?.token;
        if (token) {
            const { createHash } = await import('crypto');
            const tokenHash = createHash('sha256').update(token).digest('hex');
            await revokeSession(tokenHash);
        }

        // Actualizar estado offline y cerrar sockets activos del usuario
        if (req.user?.id) {
            await query(
                `UPDATE users SET is_online = FALSE, last_seen = NOW() WHERE id = $1`,
                [req.user.id]
            );
            disconnectUserSockets(req.user.id);
        }

        // Limpiar cookie
        res.clearCookie('token', {
            httpOnly: true,
            secure: env.NODE_ENV === 'production' || env.FRONTEND_URL.startsWith('https://'),
            sameSite: 'strict',
            path: '/'
        });

        res.json({ message: 'Sesión cerrada correctamente' });
    } catch (err) {
        console.error('Logout error:', err);
        res.status(500).json({ error: 'Error al cerrar sesión' });
    }
});

// GET /api/auth/me
router.get('/me', authMiddleware, async (req, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({ error: 'No autenticado' });
        }

        res.json({
            user: {
                id: req.user.id,
                username: req.user.username,
                email: req.user.email,
                avatar_url: req.user.avatar_url,
                is_online: req.user.is_online,
                last_seen: req.user.last_seen
            }
        });
    } catch (err) {
        console.error('Me error:', err);
        res.status(500).json({ error: 'Error al obtener usuario' });
    }
});

export default router;
