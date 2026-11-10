#!/bin/sh
# Runs once, on a fresh postgres volume (docker-entrypoint-initdb.d). Creates the login role the API
# uses: a member of izdar_app, which Alembic revision 20261110_0013 grants the row privileges it
# needs. It owns nothing, so the append-only triggers bind it. Migrations keep using POSTGRES_USER.
set -eu
: "${IZDAR_DB_RUNTIME_PASSWORD:?Set IZDAR_DB_RUNTIME_PASSWORD}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v runtime_password="$IZDAR_DB_RUNTIME_PASSWORD" <<'SQL'
CREATE ROLE izdar_app NOLOGIN;
CREATE ROLE izdar_runtime LOGIN PASSWORD :'runtime_password' IN ROLE izdar_app;
SQL
