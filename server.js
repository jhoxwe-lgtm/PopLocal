// ============================================
// !PopLocal Server - Optimizado (sin deps externas innecesarias)
// ============================================

// Cargar .env manualmente (sin dependencia dotenv)
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';

if (existsSync(resolve('.env'))) {
    const envContent = readFileSync('.env', 'utf8');
    for (const line of envContent.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
            const [key, ...valueParts] = trimmed.split('=');
            if (key && valueParts.length > 0) {
                const value = valueParts.join('=').replace(/^["']|["']$/g, '');
                if (!(key in process.env)) {
                    process.env[key] = value;
                }
            }
        }
    }
}

import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import helmet from 'helmet';

import { pool } from './src/config/db.js';
import { env } from './src/config/env.js';
import { authMiddleware } from './src/middleware/auth.js';
import { csrfProtection } from './src/middleware/csrf.js';

import authRoutes from './src/routes/auth.js';
import userRoutes from './src/routes/users.js';
import friendRoutes from './src/routes/friends.js';
import messageRoutes from './src/routes/messages.js';
import { initializeSocket } from './src/socket/index.js';
import { runMigrations } from './database/run-migrations.js';

const app = express();
const httpServer = createServer(app);

// Trust proxy configuration
const trustProxy = env.TRUST_PROXY === 'true'
    ? true
    : /^\d+$/.test(env.TRUST_PROXY)
        ? Number(env.TRUST_PROXY)
        : false;
app.set('trust proxy', trustProxy);

// ============================================
// CONFIGURACIÓN SOCKET.IO
// ============================================
const io = new Server(httpServer, {
    cors: {
        origin: env.FRONTEND_URL,
        methods: ['GET', 'POST'],
        credentials: true
    },
    pingTimeout: 60000,
    pingInterval: 25000
});

app.set('io', io);

// ============================================
// MANUAL COOKIE PARSER (reemplaza cookie-parser)
// ============================================
function parseCookies(cookieHeader) {
    const cookies = {};
    if (!cookieHeader) return cookies;
    for (const part of cookieHeader.split(';')) {
        const [key, ...valueParts] = part.trim().split('=');
        if (key) cookies[key] = valueParts.join('=');
    }
    return cookies;
}

app.use((req, res, next) => {
    req.cookies = parseCookies(req.headers.cookie);
    next();
});

// ============================================
// MANUAL CORS (reemplaza cors package)
// ============================================
app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin === env.FRONTEND_URL) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
        return res.sendStatus(204);
    }
    next();
});

// ============================================
// SIMPLE RATE LIMITER (reemplaza express-rate-limit)
// ============================================
const rateLimitStore = new Map();
const WINDOW_MS = env.RATE_LIMIT_WINDOW_MS || 900000; // 15 min
const MAX_REQUESTS = env.RATE_LIMIT_MAX_REQUESTS || 300;

function simpleRateLimit(req, res, next) {
    const ip = req.ip || req.socket.remoteAddress;
    const now = Date.now();
    const key = `${ip}:${req.path}`;

    const record = rateLimitStore.get(key);
    if (record) {
        if (now - record.start < WINDOW_MS) {
            if (record.count >= MAX_REQUESTS) {
                return res.status(429).json({ error: 'Demasiadas peticiones, intenta más tarde' });
            }
            record.count++;
        } else {
            record.count = 1;
            record.start = now;
        }
    } else {
        rateLimitStore.set(key, { count: 1, start: now });
    }

    // Limpiar entradas antiguas cada 1000 requests
    if (rateLimitStore.size > 10000) {
        for (const [k, v] of rateLimitStore.entries()) {
            if (now - v.start > WINDOW_MS * 2) rateLimitStore.delete(k);
        }
    }

    next();
}

// ============================================
// MIDDLEWARES GLOBALES
// ============================================
app.disable('x-powered-by');

app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'sha256-lPEHP/mVVPYMly/ykJF8z+ZXI52Fl8mcPTykosK3aw0='"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", "data:", "http:", "https:"],
            connectSrc: ["'self'", "ws:", "wss:"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            frameAncestors: ["'none'"],
            upgradeInsecureRequests: null
        }
    },
    hsts: env.NODE_ENV === 'production',
    crossOriginEmbedderPolicy: false
}));

// CORS manual ya aplicado arriba
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Cookie parser manual ya aplicado arriba

app.use('/api', csrfProtection);

// Rate limiting para API
app.use('/api', simpleRateLimit);

// Health check: verifica también la conexión a PostgreSQL
app.get('/health', async (req, res) => {
    let database = 'ok';
    try {
        await pool.query('SELECT 1');
    } catch {
        database = 'error';
    }

    const healthy = database === 'ok';
    res.status(healthy ? 200 : 503).json({
        status: healthy ? 'ok' : 'degraded',
        database,
        uptime: Math.floor(process.uptime()),
        timestamp: new Date().toISOString()
    });
});

// ============================================
// RUTAS API
// ============================================
app.use('/api/auth', authRoutes);
app.use('/api/users', authMiddleware, userRoutes);
app.use('/api/friends', authMiddleware, friendRoutes);
app.use('/api/messages', authMiddleware, messageRoutes);

// ============================================
// SERVIR FRONTEND ESTÁTICO
// ============================================
app.use(express.static('public', {
    etag: true,
    maxAge: 0,
    index: 'index.html'
}));

// SPA fallback
app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) {
        return next();
    }
    res.sendFile('index.html', { root: 'public' });
});

// ============================================
// MANEJO ERRORES GLOBAL
// ============================================
app.use((err, req, res, next) => {
    console.error('Error:', err);
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    const message = status === 400
        ? 'Solicitud inválida'
        : status === 413
            ? 'Solicitud demasiado grande'
            : 'Error interno del servidor';
    res.status(status).json({ error: message });
});

// ============================================
// INICIALIZAR SOCKET.IO
// ============================================
initializeSocket(io);

// ============================================
// GRACEFUL SHUTDOWN
// ============================================
const shutdown = async (signal) => {
    console.log(`\n${signal} recibido, cerrando servidor...`);
    io.close(() => console.log('Socket.io cerrado'));
    await pool.end();
    console.log('Pool PostgreSQL cerrado');
    httpServer.close(() => {
        console.log('Servidor HTTP cerrado');
        process.exit(0);
    });
    setTimeout(() => {
        console.error('Cierre forzado');
        process.exit(1);
    }, 10000);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// ============================================
// EJECUTAR MIGRACIONES Y INICIAR SERVIDOR
// ============================================
const PORT = env.PORT;

async function startServer() {
    try {
        await runMigrations();
    } catch (error) {
        console.error('❌ No se pudo iniciar: migraciones fallaron');
        process.exit(1);
    }

    httpServer.listen(PORT, '0.0.0.0', () => {
        console.log(`
╔════════════════════════════════════════════════════════════╗
║  💬 !PopLocal Server                                     ║
║  ──────────────────────────────────────────────────────  ║
║  🌐 HTTP:     http://0.0.0.0:${PORT}                        ║
║  🔌 WebSocket: ws://0.0.0.0:${PORT}                         ║
║  🗄️  DB:      PostgreSQL (localchat)                     ║
║  🌍 Env:      ${env.NODE_ENV.padEnd(20)} ║
╚═════════════════════════════════════════════════════════════╝
        `);
    });
}

startServer().catch(err => {
    console.error('❌ Error fatal al iniciar:', err);
    process.exit(1);
});