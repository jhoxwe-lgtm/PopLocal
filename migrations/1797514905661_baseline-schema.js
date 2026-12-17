/**
 * Baseline migration: Esquema completo de PopLocal v1.1.0 (incluye Fase 1)
 * Esta migración crea todas las tablas, índices, vistas y funciones desde cero.
 * Para instalaciones nuevas, se ejecuta automáticamente al arrancar.
 * Para instalaciones existentes, node-pg-migrate detecta que ya existen las tablas
 * y marca esta migración como aplicada sin ejecutarla (gracias a checkOrder).
 * Usa CREATE IF NOT EXISTS para ser idempotente y compatible con init.sql.
 */

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 */
export const up = (pgm) => {
  // ============================================
  // EXTENSIONES
  // ============================================
  pgm.createExtension('pgcrypto', { ifNotExists: true });

  // ============================================
  // TABLA: USUARIOS
  // ============================================
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS users (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      username        varchar(50)  NOT NULL UNIQUE,
      email           varchar(255) NOT NULL UNIQUE,
      password_hash   varchar(255) NOT NULL,
      avatar_url      varchar(500),
      is_online       boolean      NOT NULL DEFAULT FALSE,
      last_seen       timestamptz,
      created_at      timestamptz  NOT NULL DEFAULT NOW(),
      updated_at      timestamptz  NOT NULL DEFAULT NOW()
    );
  `);

  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);`);
  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);`);
  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_users_online ON users(is_online) WHERE is_online = TRUE;`);

  // ============================================
  // TABLA: SESIONES (JWT tokens)
  // ============================================
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS sessions (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash    varchar(64) NOT NULL UNIQUE,
      expires_at    timestamptz NOT NULL,
      created_at    timestamptz NOT NULL DEFAULT NOW(),
      user_agent    text,
      ip_address    inet
    );
  `);

  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);`);
  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);`);
  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);`);

  // ============================================
  // TABLA: SOLICITUDES DE AMISTAD
  // ============================================
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS friend_requests (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      from_user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      to_user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status          varchar(20) DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
      created_at      timestamptz DEFAULT NOW(),
      responded_at    timestamptz,
      UNIQUE(from_user_id, to_user_id)
    );
  `);

  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_friend_requests_to ON friend_requests(to_user_id, status);`);
  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_friend_requests_from ON friend_requests(from_user_id, status);`);

  // ============================================
  // TABLA: AMISTADES (bidireccional, una fila por dirección)
  // ============================================
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS friendships (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      friend_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at    timestamptz DEFAULT NOW(),
      UNIQUE(user_id, friend_id)
    );
  `);

  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_friendships_user ON friendships(user_id);`);
  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_friendships_friend ON friendships(friend_id);`);

  // ============================================
  // TABLA: MENSAJES PRIVADOS
  // ============================================
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS messages (
      id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      sender_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receiver_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content             text NOT NULL,
      read_at             timestamptz,
      delivered_at        timestamptz,
      client_message_id   uuid,
      created_at          timestamptz DEFAULT NOW()
    );
  `);

  // Índices para paginación por cursor y consultas frecuentes
  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(sender_id, receiver_id, created_at DESC, id DESC);`);
  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_messages_conversation_rev ON messages(receiver_id, sender_id, created_at DESC, id DESC);`);
  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_messages_receiver_unread ON messages(receiver_id, created_at DESC) WHERE read_at IS NULL;`);
  pgm.sql(`CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_id, created_at DESC);`);
  // Índice único parcial para idempotencia de reintentos (Fase 1)
  pgm.sql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_id ON messages(sender_id, client_message_id) WHERE client_message_id IS NOT NULL;`);

  // ============================================
  // VISTA: Conversaciones recientes (para no leídos y previews)
  // ============================================
  // Dropear la vista primero para evitar problemas con CREATE OR REPLACE VIEW
  pgm.sql(`DROP VIEW IF EXISTS v_recent_conversations;`);
  pgm.sql(`
    CREATE VIEW v_recent_conversations AS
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
    WHERE f.user_id = current_setting('app.current_user_id', true)::uuid
  `);

  // ============================================
  // FUNCIÓN: Actualizar last_seen SOLO en transiciones reales online/offline
  // ============================================
  pgm.createFunction(
    'update_last_seen_on_transition',
    [],
    {
      returns: 'trigger',
      language: 'plpgsql',
      replace: true,
    },
    `
    BEGIN
      IF NEW.is_online != OLD.is_online THEN
        NEW.last_seen = NOW();
      ELSE
        NEW.last_seen = OLD.last_seen;
      END IF;
      NEW.updated_at = NOW();
      RETURN NEW;
    END;
    `
  );

  // Trigger que SOLO actualiza last_seen en transiciones online/offline reales
  // Usamos SQL directo para evitar problemas con la API de pgm.createTrigger
  pgm.sql(`
    DROP TRIGGER IF EXISTS trigger_update_last_seen ON users;
    CREATE TRIGGER trigger_update_last_seen
    BEFORE UPDATE ON users
    FOR EACH ROW
    EXECUTE FUNCTION update_last_seen_on_transition();
  `);
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 */
export const down = (pgm) => {
  // Eliminar en orden inverso para respetar FKs
  pgm.sql(`DROP TRIGGER IF EXISTS trigger_update_last_seen ON users;`);
  pgm.dropFunction('update_last_seen_on_transition', [], { ifExists: true });
  pgm.sql(`DROP VIEW IF EXISTS v_recent_conversations;`);
  pgm.sql(`DROP TABLE IF EXISTS messages CASCADE;`);
  pgm.sql(`DROP TABLE IF EXISTS friendships CASCADE;`);
  pgm.sql(`DROP TABLE IF EXISTS friend_requests CASCADE;`);
  pgm.sql(`DROP TABLE IF EXISTS sessions CASCADE;`);
  pgm.sql(`DROP TABLE IF EXISTS users CASCADE;`);
  pgm.dropExtension('pgcrypto', { ifExists: true });
};