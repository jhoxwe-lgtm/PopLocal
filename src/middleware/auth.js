import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { query } from '../config/db.js';
import { createHash } from 'crypto';

// Hash del token para almacenar en BD (no guardar el token plano)
function hashToken(token) {
    return createHash('sha256').update(token).digest('hex');
}

export async function authMiddleware(req, res, next) {
    try {
        // Leer token de cookie HttpOnly
        const token = req.cookies?.token;

        if (!token) {
            return res.status(401).json({ error: 'No autenticado' });
        }

        // Verificar JWT
        let decoded;
        try {
            decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
        } catch (err) {
            if (err.name === 'TokenExpiredError') {
                return res.status(401).json({ error: 'Sesión expirada', code: 'TOKEN_EXPIRED' });
            }
            return res.status(401).json({ error: 'Token inválido' });
        }

        // Verificar que la sesión existe y no ha sido revocada
        const tokenHash = hashToken(token);
        const sessionResult = await query(
            `SELECT s.user_id AS id, s.user_id, s.token_hash, s.expires_at,
                    u.username, u.email, u.avatar_url, u.is_online, u.last_seen
             FROM sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
            [tokenHash]
        );

        if (sessionResult.rows.length === 0) {
            return res.status(401).json({ error: 'Sesión inválida o revocada', code: 'SESSION_REVOKED' });
        }

        // Adjuntar usuario a request
        req.user = sessionResult.rows[0];
        req.token = token;
        req.tokenHash = tokenHash;

        next();
    } catch (err) {
        console.error('Auth middleware error:', err);
        res.status(500).json({ error: 'Error de autenticación' });
    }
}

// Middleware opcional - no falla si no hay token
export async function optionalAuth(req, res, next) {
    try {
        const token = req.cookies?.token;
        if (!token) {
            req.user = null;
            return next();
        }

        const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
        const tokenHash = hashToken(token);

        const sessionResult = await query(
            `SELECT s.user_id AS id, s.user_id, s.token_hash, s.expires_at,
                    u.username, u.email, u.avatar_url, u.is_online, u.last_seen
             FROM sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
            [tokenHash]
        );

        req.user = sessionResult.rows[0] || null;
        req.token = token;
        next();
    } catch (err) {
        req.user = null;
        next();
    }
}

// Convierte duraciones tipo "7d", "12h", "30m", "60s" o segundos a milisegundos
function parseDurationToMs(value, fallbackMs = 7 * 24 * 60 * 60 * 1000) {
    const match = /^(\d+)\s*([smhd])?$/i.exec(String(value ?? '').trim());
    if (!match) return fallbackMs;
    const amount = Number(match[1]);
    const unit = (match[2] || 's').toLowerCase();
    const multipliers = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 };
    return amount * multipliers[unit];
}

// Generar tokens y crear sesión
export async function createSession(userId, res) {
    const accessToken = jwt.sign(
        { userId },
        env.JWT_SECRET,
        { expiresIn: env.JWT_EXPIRES_IN }
    );

    const tokenHash = hashToken(accessToken);
    const maxAgeMs = parseDurationToMs(env.JWT_EXPIRES_IN);
    const expiresAt = new Date(Date.now() + maxAgeMs);

    await query(
        `INSERT INTO sessions (user_id, token_hash, expires_at)
         VALUES ($1, $2, $3)`,
        [userId, tokenHash, expiresAt]
    );

    // Cookie HttpOnly, Secure (en prod o si el frontend usa HTTPS), SameSite
    res.cookie('token', accessToken, {
        httpOnly: true,
        secure: env.NODE_ENV === 'production' || env.FRONTEND_URL.startsWith('https://'),
        sameSite: 'strict',
        maxAge: maxAgeMs,
        path: '/'
    });

    return accessToken;
}

// Revocar sesión (logout)
export async function revokeSession(tokenHash) {
    await query(`DELETE FROM sessions WHERE token_hash = $1`, [tokenHash]);
}

// Revocar todas las sesiones de un usuario
export async function revokeAllUserSessions(userId) {
    await query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
}

// Limpiar sesiones expiradas (llamar periódicamente)
export async function cleanExpiredSessions() {
    await query(`DELETE FROM sessions WHERE expires_at < NOW()`);
}
