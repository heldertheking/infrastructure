#!/usr/bin/env bash

set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/heldertheking/infrastructure.git}"
BRANCH="${BRANCH:-master}"
ROOT="${PERIPHERY_ROOT_DIRECTORY:-/etc/komodo}"

DEST="${ROOT}/repos/infrastructure"
BACKUP_DIR="${ROOT}/env-backup"

ENV_STACKS=(management)

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mwarn:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

for bin in docker git openssl sed; do
  command -v "$bin" >/dev/null || die "$bin is required"
done
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required"

mkdir -p "$(dirname "$DEST")"
if [ -d "$DEST/.git" ]; then
  log "Updating $DEST"
  git -C "$DEST" fetch --prune origin
  git -C "$DEST" checkout "$BRANCH"
  git -C "$DEST" pull --ff-only origin "$BRANCH"
else
  [ -e "$DEST" ] && die "$DEST exists but is not a git checkout"
  log "Cloning $REPO_URL ($BRANCH) to $DEST"
  git clone --branch "$BRANCH" "$REPO_URL" "$DEST"
fi
cd "$DEST"

generate_secrets() {
  local f="$1"
  while grep -q '__GENERATE__' "$f"; do
    sed -i "0,/__GENERATE__/s//$(openssl rand -hex 24)/" "$f"
  done
}

set_var() {
  local file="$1" key="$2" value="$3"
  if grep -q "^${key}=" "$file"; then
    local esc
    esc=$(printf '%s' "$value" | sed -e 's/[\/&|]/\\&/g')
    sed -i "s|^${key}=.*|${key}=${esc}|" "$file"
  else
    printf '%s=%s\n' "$key" "$value" >>"$file"
  fi
}

GLOBAL_ENV="stacks/.env"
if [ -f "$GLOBAL_ENV" ]; then
  log "$GLOBAL_ENV already exists - keeping it"
else
  log "Creating $GLOBAL_ENV"
  cp stacks/.env.example "$GLOBAL_ENV"

  if [ -z "${DOMAIN:-}" ] && [ -t 0 ]; then
    read -r -p "Primary domain (e.g. example.com): " DOMAIN
  fi
  [ -n "${DOMAIN:-}" ] || die "DOMAIN is not set (export DOMAIN=example.com)"

  if [ -z "${TAILSCALE_IP:-}" ] && command -v tailscale >/dev/null; then
    TAILSCALE_IP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
  fi
  [ -n "${TAILSCALE_IP:-}" ] || die "TAILSCALE_IP is not set and tailscale is not available (export TAILSCALE_IP=100.x.y.z)"

  set_var "$GLOBAL_ENV" DOMAIN       "$DOMAIN"
  set_var "$GLOBAL_ENV" TAILSCALE_IP "$TAILSCALE_IP"
  set_var "$GLOBAL_ENV" APPDATA      "${APPDATA:-/srv/appdata}"
  set_var "$GLOBAL_ENV" STORAGE      "${STORAGE:-/mnt/storage}"
  set_var "$GLOBAL_ENV" LOGGING      "${LOGGING:-/var/log}"
  set_var "$GLOBAL_ENV" BACKUPS      "${BACKUPS:-/mnt/storage/backups}"
  [ -n "${TZ:-}" ] && set_var "$GLOBAL_ENV" TZ "$TZ"
fi

for s in "${ENV_STACKS[@]}"; do
  env_file="stacks/$s/.env"
  example="stacks/$s/.env.example"
  if [ -f "$env_file" ]; then
    log "$s: .env already exists - keeping it"
  elif [ -f "$example" ]; then
    log "$s: creating .env"
    cp "$example" "$env_file"
    generate_secrets "$env_file"
    chmod 600 "$env_file"
  fi
done
chmod 600 "$GLOBAL_ENV"
set_var stacks/management/.env PERIPHERY_ROOT_DIRECTORY "$ROOT"

log "Backing up .env files to $BACKUP_DIR"
umask 077
mkdir -p "$BACKUP_DIR/stacks"
cp -p "$GLOBAL_ENV" "$BACKUP_DIR/stacks/.env"
for s in "${ENV_STACKS[@]}"; do
  [ -f "stacks/$s/.env" ] && { mkdir -p "$BACKUP_DIR/stacks/$s"; cp -p "stacks/$s/.env" "$BACKUP_DIR/stacks/$s/.env"; }
done

set -a; . "$GLOBAL_ENV"; set +a

docker network inspect public-net >/dev/null 2>&1 || { log "Creating docker network public-net"; docker network create public-net >/dev/null; }

log "Preparing data directories under $APPDATA and $BACKUPS"
mkdir -p "$BACKUPS/komodo" \
         "$APPDATA/monitoring/prometheus" "$APPDATA/monitoring/loki" "$APPDATA/monitoring/grafana" \
         "$APPDATA/monitoring/alloy" "$APPDATA/monitoring/uptime-kuma"
chown 65534:65534 "$APPDATA/monitoring/prometheus" || warn "could not chown prometheus dir (run as root)"
chown 10001:10001 "$APPDATA/monitoring/loki"       || warn "could not chown loki dir (run as root)"
chown 472:472     "$APPDATA/monitoring/grafana"    || warn "could not chown grafana dir (run as root)"

log "Starting the management stack (Komodo)"
docker compose -f stacks/management/compose.yaml \
  --env-file stacks/.env --env-file stacks/management/.env up -d

admin_user="$(grep '^KOMODO_INIT_ADMIN_USERNAME=' stacks/management/.env | cut -d= -f2-)"
admin_pass="$(grep '^KOMODO_INIT_ADMIN_PASSWORD=' stacks/management/.env | cut -d= -f2-)"

cat <<EOF

Komodo is starting.
  URL (tailnet):  http://${TAILSCALE_IP}:9120
  URL (public):   https://management.${DOMAIN}   (once the ingress stack is up)
  Login:          ${admin_user} / ${admin_pass}
  Komodo's own secrets: ${DEST}/stacks/management/.env (backup: ${BACKUP_DIR})

Next: in Komodo create ONE Resource Sync, then execute it:
  name: homelab-sync   git: github.com / ${REPO_URL#https://github.com/}
  branch: ${BRANCH}   resource path: stacks/management/config/komodo
See stacks/management/README.md.
EOF
