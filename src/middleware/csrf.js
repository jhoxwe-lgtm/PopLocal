import { env } from '../config/env.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function requestOrigin(req) {
    const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const protocol = forwardedProto || req.protocol;
    return `${protocol}://${req.get('host')}`;
}

// Defensa CSRF basada en Origin/Referer para endpoints autenticados.
// Se permite el origen configurado y el mismo origen del host local (necesario
// cuando se accede desde Android mediante http://IP:3000).
export function csrfProtection(req, res, next) {
    if (SAFE_METHODS.has(req.method) || !req.cookies?.token) return next();

    const allowedOrigins = new Set([env.FRONTEND_URL, requestOrigin(req)]);
    const origin = req.get('origin');
    const referer = req.get('referer');

    if (origin && !allowedOrigins.has(origin)) {
        return res.status(403).json({ error: 'Origen no permitido', code: 'CSRF_ORIGIN' });
    }

    if (!origin && referer) {
        try {
            if (!allowedOrigins.has(new URL(referer).origin)) {
                return res.status(403).json({ error: 'Origen no permitido', code: 'CSRF_ORIGIN' });
            }
        } catch {
            return res.status(403).json({ error: 'Origen no permitido', code: 'CSRF_ORIGIN' });
        }
    }

    next();
}
