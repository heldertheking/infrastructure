#!/bin/sh
# Creates one role + database per app on first start of productivity-db.
# Runs only when the data directory is empty (postgres docker-entrypoint behaviour).
set -eu

create_db() {
  name="$1"
  password="$2"
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<EOSQL
CREATE ROLE ${name} LOGIN PASSWORD '${password}';
CREATE DATABASE ${name} OWNER ${name};
EOSQL
}

create_db kaneo "$PRODUCTIVITY_DB_KANEO_PASSWORD"
create_db docmost "$PRODUCTIVITY_DB_DOCMOST_PASSWORD"
