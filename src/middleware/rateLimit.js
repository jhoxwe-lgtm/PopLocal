// Rate limiter en memoria (reemplaza express-rate-limit).
// Exporta funciones middleware listas para usar en Express:
//   router.post('/ruta', authLimiter, handler)
class RateLimiter {
    constructor({ windowMs, max, message, keyGenerator, skipSuccessfulRequests = false }) {
        this.windowMs = windowMs;
        this.max = max;
        this.message = message;
        this.keyGenerator = keyGenerator;
        this.skipSuccessfulRequests = skipSuccessfulRequests;
        this.store = new Map();
    }

    middleware() {
        return (req, res, next) => {
            const key = this.keyGenerator(req);
            const now = Date.now();
            let record = this.store.get(key);

            if (!record || now - record.start >= this.windowMs) {
                record = { count: 0, start: now };
                this.store.set(key, record);
            }

            if (record.count >= this.max) {
                res.setHeader('Retry-After', Math.ceil((record.start + this.windowMs - now) / 1000));
                return res.status(429).json(this.message);
            }

            record.count++;

            // Si solo cuentan los intentos fallidos, descontar los exitosos al terminar
            if (this.skipSuccessfulRequests) {
                res.once('finish', () => {
                    if (res.statusCode < 400 && record.count > 0) record.count--;
                });
            }

            res.setHeader('X-RateLimit-Limit', this.max);
            res.setHeader('X-RateLimit-Remaining', Math.max(0, this.max - record.count));
            res.setHeader('X-RateLimit-Reset', new Date(record.start + this.windowMs).toISOString());

            next();
        };
    }

    cleanup() {
        const now = Date.now();
        for (const [key, record] of this.store.entries()) {
            if (now - record.start > this.windowMs * 2) this.store.delete(key);
        }
    }
}

// Rate limiter específico para auth (más estricto, solo intentos fallidos)
const auth = new RateLimiter({
    windowMs: 15 * 60 * 1000, // 15 minutos
    max: 20,
    message: {
        error: 'Demasiados intentos de login. Intenta en 15 minutos.',
        code: 'RATE_LIMITED'
    },
    keyGenerator: (req) => req.ip,
    skipSuccessfulRequests: true
});

// Rate limiter para envío de mensajes
const messages = new RateLimiter({
    windowMs: 60 * 1000, // 1 minuto
    max: 30,
    message: {
        error: 'Demasiados mensajes. Espera un momento.',
        code: 'RATE_LIMITED'
    },
    keyGenerator: (req) => req.user?.id || req.ip
});

// Rate limiter para solicitudes de amistad
const friendRequests = new RateLimiter({
    windowMs: 60 * 60 * 1000, // 1 hora
    max: 20,
    message: {
        error: 'Demasiadas solicitudes de amistad. Espera un poco.',
        code: 'RATE_LIMITED'
    },
    keyGenerator: (req) => req.user?.id || req.ip
});

// Limpiar entradas antiguas periódicamente (unref para no bloquear el cierre del proceso)
const cleanupTimer = setInterval(() => {
    auth.cleanup();
    messages.cleanup();
    friendRequests.cleanup();
}, 5 * 60 * 1000);
cleanupTimer.unref();

// Middlewares listos para Express (misma API que express-rate-limit)
export const authLimiter = auth.middleware();
export const messageLimiter = messages.middleware();
export const friendRequestLimiter = friendRequests.middleware();
