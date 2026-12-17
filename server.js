import dotenv from 'dotenv';
// No sobrescribir variables de entorno ya definidas (ej. por Docker Compose)
dotenv.config({ override: false });
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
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

// Hacer io accesible en req.app para rutas HTTP
app.set('io', io);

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
app.use(cors({
    origin: env.FRONTEND_URL,
    credentials: true
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use('/api', csrfProtection);

// Rate limiting general solo para la API (no para estáticos ni socket.io)
app.use('/api', rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX_REQUESTS,
    message: { error: 'Demasiadas peticiones, intenta más tarde' },
    standardHeaders: true,
    legacyHeaders: false
}));

// Health check
app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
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
    // Sin caché larga: así los clientes (móvil/web) reciben siempre la última versión
    maxAge: 0,
    index: 'index.html'
}));

// SPA fallback - servir index.html para rutas no API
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
    // Errores de cliente (JSON mal formado, cuerpo demasiado grande): mensaje genérico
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

    // Cerrar conexiones Socket.io
    io.close(() => {
        console.log('Socket.io cerrado');
    });

    // Cerrar pool PostgreSQL
    await pool.end();
    console.log('Pool PostgreSQL cerrado');

    // Cerrar servidor HTTP
    httpServer.close(() => {
        console.log('Servidor HTTP cerrado');
        process.exit(0);
    });

    // Forzar salida después de 10s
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
    // Ejecutar migraciones antes de iniciar el servidor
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