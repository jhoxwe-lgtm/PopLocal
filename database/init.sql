-- ============================================
-- !PopLocal - Esquema PostgreSQL Completo
-- ============================================

-- Extensiones necesarias
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================
-- TABLA: USUARIOS
-- ============================================
CREATE TABLE users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username        VARCHAR(50) UNIQUE NOT NULL,
    email           VARCHAR(100) UNIQUE NOT NULL,
    password_hash   VARCHAR(255) NOT NULL,
    avatar_url      VARCHAR(500),
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    last_seen       TIMESTAMPTZ DEFAULT NOW(),
    is_online       BOOLEAN DEFAULT FALSE
);

-- Índices usuarios
CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_username ON users(username);
CREATE INDEX idx_users_online ON users(is_online) WHERE is_online = TRUE;

-- ============================================
-- TABLA: SOLICITUDES DE AMISTAD
-- ============================================
CREATE TABLE friend_requests (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    from_user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status          VARCHAR(20) DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    responded_at    TIMESTAMPTZ,
    UNIQUE(from_user_id, to_user_id)
);

-- Índices solicitudes
CREATE INDEX idx_friend_requests_to ON friend_requests(to_user_id, status);
CREATE INDEX idx_friend_requests_from ON friend_requests(from_user_id, status);

-- ============================================
-- TABLA: AMISTADES (bidireccional, una fila por dirección)
-- ============================================
CREATE TABLE friendships (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    friend_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_id, friend_id)
);

-- Índices amistades
CREATE INDEX idx_friendships_user ON friendships(user_id);
CREATE INDEX idx_friendships_friend ON friendships(friend_id);

-- ============================================
-- TABLA: MENSAJES PRIVADOS
-- ============================================
CREATE TABLE messages (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sender_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    receiver_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content         TEXT NOT NULL,
    read_at         TIMESTAMPTZ,
    delivered_at    TIMESTAMPTZ,
    client_message_id UUID,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Índices mensajes
CREATE INDEX idx_messages_conversation ON messages(sender_id, receiver_id, created_at DESC, id DESC);
CREATE INDEX idx_messages_conversation_rev ON messages(receiver_id, sender_id, created_at DESC, id DESC);
CREATE INDEX idx_messages_receiver_unread ON messages(receiver_id, created_at DESC) WHERE read_at IS NULL;
CREATE INDEX idx_messages_sender ON messages(sender_id, created_at DESC);
-- Idempotencia de envíos: un cliente no puede duplicar el mismo mensaje al reintentar
CREATE UNIQUE INDEX idx_messages_client_id ON messages(sender_id, client_message_id)
    WHERE client_message_id IS NOT NULL;

-- ============================================
-- TABLA: SESIONES JWT (para invalidación)
-- ============================================
CREATE TABLE sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash      VARCHAR(255) NOT NULL,
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Índices sesiones
CREATE INDEX idx_sessions_token ON sessions(token_hash);
CREATE INDEX idx_sessions_user ON sessions(user_id);
-- Índice simple para sesiones (sin WHERE, la limpieza la hace el servidor Node.js)
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

-- ============================================
-- FUNCIONES Y TRIGGERS
-- ============================================

-- Función: Actualizar last_seen (se conserva por compatibilidad de permisos;
-- la presencia y last_seen se actualizan explícitamente desde Socket.io para
-- que editar el perfil no falsee la última conexión).
CREATE OR REPLACE FUNCTION update_last_seen()
RETURNS TRIGGER AS $$
BEGIN
    NEW.last_seen = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Función: Crear amistad bidireccional al aceptar solicitud
CREATE OR REPLACE FUNCTION create_bidirectional_friendship()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.status = 'accepted' AND OLD.status = 'pending' THEN
        -- Insertar en ambas direcciones
        INSERT INTO friendships (user_id, friend_id)
        VALUES (NEW.from_user_id, NEW.to_user_id)
        ON CONFLICT (user_id, friend_id) DO NOTHING;

        INSERT INTO friendships (user_id, friend_id)
        VALUES (NEW.to_user_id, NEW.from_user_id)
        ON CONFLICT (user_id, friend_id) DO NOTHING;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_create_friendship
    AFTER UPDATE ON friend_requests
    FOR EACH ROW
    EXECUTE FUNCTION create_bidirectional_friendship();

-- Función: Limpiar sesiones expiradas
CREATE OR REPLACE FUNCTION clean_expired_sessions()
RETURNS VOID AS $$
BEGIN
    DELETE FROM sessions WHERE expires_at < NOW();
END;
$$ LANGUAGE plpgsql;

-- ============================================
-- VISTAS ÚTILES
-- ============================================

-- Vista: Amigos con info básica
CREATE OR REPLACE VIEW v_friends AS
SELECT
    f.user_id,
    f.friend_id,
    u.username AS friend_username,
    u.email AS friend_email,
    u.avatar_url AS friend_avatar,
    u.is_online AS friend_online,
    u.last_seen AS friend_last_seen,
    f.created_at AS friendship_since
FROM friendships f
JOIN users u ON u.id = f.friend_id;

-- Vista: Conversaciones recientes (último mensaje por amigo)
CREATE OR REPLACE VIEW v_recent_conversations AS
SELECT DISTINCT ON (u.id)
    u.id AS friend_id,
    u.username,
    u.email,
    u.avatar_url,
    u.is_online,
    u.last_seen,
    m.id AS last_message_id,
    m.content AS last_message_content,
    m.sender_id AS last_message_sender_id,
    m.created_at AS last_message_at,
    m.read_at AS last_message_read_at,
    CASE WHEN m.read_at IS NULL AND m.receiver_id = (SELECT id FROM users WHERE id = u.id) THEN TRUE ELSE FALSE END AS has_unread
FROM users u
JOIN friendships f ON f.friend_id = u.id
LEFT JOIN LATERAL (
    SELECT * FROM messages
    WHERE (sender_id = f.user_id AND receiver_id = f.friend_id)
       OR (sender_id = f.friend_id AND receiver_id = f.user_id)
    ORDER BY created_at DESC
    LIMIT 1
) m ON TRUE
WHERE f.user_id = (SELECT id FROM users WHERE id = u.id); -- Se filtra en query

-- ============================================
-- DATOS DE PRUEBA (OPCIONAL - descomenta para probar)
-- ============================================
-- INSERT INTO users (username, email, password_hash) VALUES
-- ('admin', 'admin@local.chat', '$2a$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewdBPj/RK.PZvO.S'), -- pass: admin123
-- ('usuario1', 'user1@local.chat', '$2a$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewdBPj/RK.PZvO.S'),
-- ('usuario2', 'user2@local.chat', '$2a$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewdBPj/RK.PZvO.S');

-- ============================================
-- PERMISOS PARA USUARIO DE APLICACIÓN (chat_app)
-- ============================================
-- Permitir a chat_app crear tablas (necesario para migraciones automáticas)
GRANT CREATE ON SCHEMA public TO chat_app;
GRANT USAGE, CREATE ON SCHEMA public TO chat_app;

-- Transferir ownership de todas las tablas a chat_app para que pueda crear índices
ALTER TABLE users OWNER TO chat_app;
ALTER TABLE sessions OWNER TO chat_app;
ALTER TABLE friend_requests OWNER TO chat_app;
ALTER TABLE friendships OWNER TO chat_app;
ALTER TABLE messages OWNER TO chat_app;

-- Transferir ownership de la vista a chat_app para que pueda recrearla
ALTER VIEW v_recent_conversations OWNER TO chat_app;