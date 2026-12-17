-- Esquema de test: idéntico a init.sql pero para base de datos de prueba
-- Se ejecuta automáticamente por el entrypoint de postgres

-- ============================================
-- EXTENSIONES
-- ============================================
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================
-- TABLA: USUARIOS
-- ============================================
CREATE TABLE users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username        VARCHAR(50)  NOT NULL UNIQUE,
    email           VARCHAR(255) NOT NULL UNIQUE,
    password_hash   VARCHAR(255) NOT NULL,
    avatar_url      VARCHAR(500),
    is_online       BOOLEAN      NOT NULL DEFAULT FALSE,
    last_seen       TIMESTAMPTZ,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_username ON users(username);
CREATE INDEX idx_users_online ON users(is_online) WHERE is_online = TRUE;

-- ============================================
-- TABLA: SESIONES (JWT tokens)
-- ============================================
CREATE TABLE sessions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash    VARCHAR(64) NOT NULL UNIQUE,
    expires_at    TIMESTAMPTZ NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_agent    TEXT,
    ip_address    INET
);

CREATE INDEX idx_sessions_token ON sessions(token_hash);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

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

CREATE INDEX idx_friend_requests_to ON friend_requests(to_user_id, status);
CREATE INDEX idx_friend_requests_from ON friend_requests(from_user_id, status);

-- ============================================
-- TABLA: AMISTADES (relación simétrica)
-- ============================================
CREATE TABLE friendships (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    friend_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, friend_id)
);

CREATE INDEX idx_friendships_user ON friendships(user_id);
CREATE INDEX idx_friendships_friend ON friendships(friend_id);

-- ============================================
-- TABLA: MENSAJES PRIVADOS
-- ============================================
CREATE TABLE messages (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sender_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    receiver_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content             TEXT NOT NULL,
    read_at             TIMESTAMPTZ,
    delivered_at        TIMESTAMPTZ,
    client_message_id   UUID,
    created_at          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_messages_conversation ON messages(sender_id, receiver_id, created_at DESC, id DESC);
CREATE INDEX idx_messages_conversation_rev ON messages(receiver_id, sender_id, created_at DESC, id DESC);
CREATE INDEX idx_messages_receiver_unread ON messages(receiver_id, created_at DESC) WHERE read_at IS NULL;
CREATE INDEX idx_messages_sender ON messages(sender_id, created_at DESC);
CREATE UNIQUE INDEX idx_messages_client_id ON messages(sender_id, client_message_id) WHERE client_message_id IS NOT NULL;

-- ============================================
-- VISTA: Conversaciones recientes (para no leídos y previews)
-- ============================================
CREATE OR REPLACE VIEW v_recent_conversations AS
SELECT
    u.id AS friend_id,
    u.username AS friend_username,
    u.avatar_url AS friend_avatar,
    u.is_online AS friend_is_online,
    u.last_seen AS friend_last_seen,
    f.created_at AS friendship_since,
    COALESCE(unread.unread_count, 0) AS unread_count,
    lm.content AS last_message_content,
    lm.created_at AS last_message_at,
    lm.sender_id AS last_message_sender_id,
    lm.client_message_id AS last_message_client_id
FROM friendships f
JOIN users u ON u.id = f.friend_id
LEFT JOIN (
    SELECT
        sender_id AS friend_id,
        COUNT(*) AS unread_count
    FROM messages
    WHERE read_at IS NULL
    GROUP BY sender_id
) unread ON unread.friend_id = f.friend_id
LEFT JOIN LATERAL (
    SELECT content, created_at, sender_id, client_message_id
    FROM messages
    WHERE (sender_id = f.user_id AND receiver_id = f.friend_id)
       OR (sender_id = f.friend_id AND receiver_id = f.user_id)
    ORDER BY created_at DESC, id DESC
    LIMIT 1
) lm ON true
WHERE f.user_id = current_setting('app.current_user_id', true)::uuid;

-- ============================================
-- FUNCIÓN: Actualizar last_seen (solo en transiciones reales)
-- ============================================
CREATE OR REPLACE FUNCTION update_last_seen_on_transition()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.is_online != OLD.is_online THEN
        NEW.last_seen = NOW();
    ELSE
        NEW.last_seen = OLD.last_seen;
    END IF;
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Trigger que SOLO actualiza last_seen en transiciones online/offline reales
DROP TRIGGER IF EXISTS trigger_update_last_seen ON users;
CREATE TRIGGER trigger_update_last_seen
    BEFORE UPDATE ON users
    FOR EACH ROW
    EXECUTE FUNCTION update_last_seen_on_transition();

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