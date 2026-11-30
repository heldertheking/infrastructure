#!/usr/bin/env bash
# Bootstrap the homelab on a fresh Docker host:
#   1. clone (or fast-forward) this repo to where Komodo expects it
#   2. create the gitignored .env files Komodo itself needs (global + management),
#      generating random secrets
#   3. prepare data directories with the right ownership
#   4. start the Komodo (management) stack by hand
# Komodo then takes over every other stack via the Resource Sync in
# stacks/management/config/komodo/resources.toml. Those stacks get their
# environment variables pasted into Komodo (per stack, from each .env.example),
# so no .env files are created for them here.
#
# Run as root (or a user that can write to $PERIPHERY_ROOT_DIRECTORY):
#   sudo ./scripts/bootstrap.sh
#   curl -fsSL https://raw.githubusercontent.com/heldertheking/infrastructure/master/scripts/bootstrap.sh | sudo bash
#
# Overridable environment variables:
#   REPO_URL, BRANCH, PERIPHERY_ROOT_DIRECTORY, DOMAIN, TAILSCALE_IP,
#   APPDATA, STORAGE, LOGGING, BACKUPS, TZ
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/heldertheking/infrastructure.git}"
BRANCH="${BRANCH:-master}"
ROOT="${PERIPHERY_ROOT_DIRECTORY:-/etc/komodo}"
# Komodo resolves a linked Repo named "infrastructure" to ${ROOT}/repos/infrastructure
DEST="${ROOT}/repos/infrastructure"
BACKUP_DIR="${ROOT}/env-backup"

# Stacks started by hand (not managed by Komodo) and therefore needing a .env on the host
ENV_STACKS=(management)

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mwarn:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

for bin in docker git openssl sed; do
  command -v "$bin" >/dev/null || die "$bin is required"
done
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required"

# ── 1. clone / update ────────────────────────────────────────────────────────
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

# ── 2. env files ─────────────────────────────────────────────────────────────
# Replace every __GENERATE__ marker with its own random secret.
generate_secrets() {
  local f="$1"
  while grep -q '__GENERATE__' "$f"; do
    sed -i "0,/__GENERATE__/s//$(openssl rand -hex 24)/" "$f"
  done
}

# Set KEY=value in an env file (value may contain any character except newline).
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

# Komodo manages this same checkout and may re-clone it (deleting untracked
# files such as .env), so keep a copy outside the checkout.
log "Backing up .env files to $BACKUP_DIR"
umask 077
mkdir -p "$BACKUP_DIR/stacks"
cp -p "$GLOBAL_ENV" "$BACKUP_DIR/stacks/.env"
for s in "${ENV_STACKS[@]}"; do
  [ -f "stacks/$s/.env" ] && { mkdir -p "$BACKUP_DIR/stacks/$s"; cp -p "stacks/$s/.env" "$BACKUP_DIR/stacks/$s/.env"; }
done

# ── 3. host preparation ──────────────────────────────────────────────────────
# shellcheck disable=SC1090
set -a; . "$GLOBAL_ENV"; set +a

docker network inspect public-net >/dev/null 2>&1 || { log "Creating docker network public-net"; docker network create public-net >/dev/null; }

log "Preparing data directories under $APPDATA and $BACKUPS"
mkdir -p "$BACKUPS/komodo" \
         "$APPDATA/monitoring/prometheus" "$APPDATA/monitoring/loki" "$APPDATA/monitoring/grafana" \
         "$APPDATA/monitoring/alloy" "$APPDATA/monitoring/uptime-kuma"
chown 65534:65534 "$APPDATA/monitoring/prometheus" || warn "could not chown prometheus dir (run as root)"
chown 10001:10001 "$APPDATA/monitoring/loki"       || warn "could not chown loki dir (run as root)"
chown 472:472     "$APPDATA/monitoring/grafana"    || warn "could not chown grafana dir (run as root)"

# ── 4. start Komodo ──────────────────────────────────────────────────────────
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
