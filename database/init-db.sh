#!/usr/bin/env bash
set -Eeuo pipefail

: "${POSTGRES_APP_USER:?POSTGRES_APP_USER es obligatorio}"
: "${POSTGRES_APP_PASSWORD:?POSTGRES_APP_PASSWORD es obligatorio}"

if [ "$POSTGRES_APP_USER" = "$POSTGRES_USER" ]; then
    echo "POSTGRES_APP_USER debe ser distinto de POSTGRES_USER" >&2
    exit 1
fi

echo "Creando/asegurando el rol de aplicación: ${POSTGRES_APP_USER}"

psql \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    --set=app_user="$POSTGRES_APP_USER" \
    --set=app_password="$POSTGRES_APP_PASSWORD" \
    --set=admin_user="$POSTGRES_USER" \
    --set=db_name="$POSTGRES_DB" <<'EOSQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'app_user', :'app_password')
WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = :'app_user'
) \gexec

SELECT format(
    'ALTER ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
    :'app_user',
    :'app_password'
) \gexec
EOSQL

echo "Inicializando el esquema"
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f /opt/pop/init.sql

echo "Aplicando permisos mínimos al rol de aplicación"
psql \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    --set=app_user="$POSTGRES_APP_USER" \
    --set=admin_user="$POSTGRES_USER" \
    --set=db_name="$POSTGRES_DB" <<'EOSQL'
GRANT CONNECT ON DATABASE :"db_name" TO :"app_user";
GRANT USAGE ON SCHEMA public TO :"app_user";

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE users, friend_requests, friendships, messages, sessions
    TO :"app_user";

GRANT EXECUTE
    ON FUNCTION update_last_seen(), create_bidirectional_friendship(), clean_expired_sessions()
    TO :"app_user";

GRANT EXECUTE ON FUNCTION gen_random_uuid() TO :"app_user";

ALTER DEFAULT PRIVILEGES FOR ROLE :"admin_user" IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"admin_user" IN SCHEMA public
    GRANT EXECUTE ON FUNCTIONS TO :"app_user";
EOSQL

echo "Rol de aplicación configurado correctamente"
