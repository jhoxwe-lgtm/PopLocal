import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

// Rate limiter específico para auth (más estricto)
export const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutos
    max: 20, // 20 intentos fallidos por ventana
    message: {
        error: 'Demasiados intentos de login. Intenta en 15 minutos.',
        code: 'RATE_LIMITED'
    },
    standardHeaders: true,
    legacyHeaders: false,
    // Solo contar por IP (no por usuario ya que no está logueado)
    keyGenerator: (req) => req.ip,
    // Solo contar intentos fallidos (no bloquear logins normales)
    skipSuccessfulRequests: true,
    skipFailedRequests: false
});

// Rate limiter para envío de mensajes
export const messageLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minuto
    max: 30, // 30 mensajes por minuto
    message: {
        error: 'Demasiados mensajes. Espera un momento.',
        code: 'RATE_LIMITED'
    },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || req.ip
});

// Rate limiter para solicitudes de amistad
export const friendRequestLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hora
    max: 20, // 20 solicitudes por hora
    message: {
        error: 'Demasiadas solicitudes de amistad. Espera un poco.',
        code: 'RATE_LIMITED'
    },
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || req.ip
});