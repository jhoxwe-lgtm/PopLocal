// Utilidades compartidas para Socket.io
let ioInstance = null;

export function setIO(io) {
    ioInstance = io;
}

export function getIO() {
    return ioInstance;
}

// Enviar evento a un usuario específico (por userId)
export function emitToUser(userId, event, data) {
    if (ioInstance) {
        ioInstance.to(`user:${userId}`).emit(event, data);
    }
}

// Enviar evento a múltiples usuarios
export function emitToUsers(userIds, event, data) {
    userIds.forEach(id => {
        emitToUser(id, event, data);
    });
}

// Broadcast a todos menos al remitente
export function broadcastToOthers(socket, event, data) {
    socket.broadcast.emit(event, data);
}

// Unir usuario a su room personal
export function joinUserRoom(socket, userId) {
    socket.join(`user:${userId}`);
}

// Salir de room
export function leaveUserRoom(socket, userId) {
    socket.leave(`user:${userId}`);
}

// Indica si el usuario tiene al menos una conexión Socket.io activa
export function hasConnectedUser(userId) {
    if (!ioInstance) return false;
    const room = ioInstance.sockets.adapter.rooms.get(`user:${userId}`);
    return !!room && room.size > 0;
}

// Validar formato UUID (evita errores de PostgreSQL con entradas arbitrarias)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value) {
    return typeof value === 'string' && UUID_RE.test(value);
}

// Limitador de tasa en memoria por clave (ventana fija). Devuelve true si se permite.
const buckets = new Map();

export function checkRateLimit(key, windowMs, max) {
    const now = Date.now();
    const entry = buckets.get(key);
    if (!entry || now - entry.start >= windowMs) {
        buckets.set(key, { start: now, count: 1 });
        return true;
    }
    entry.count += 1;
    return entry.count <= max;
}

// Limpieza periódica de cubos caducados
setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets) {
        if (now - entry.start > 60 * 60 * 1000) buckets.delete(key);
    }
}, 10 * 60 * 1000).unref();
