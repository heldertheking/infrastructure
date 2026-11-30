# Homelab Infrastructure

A Docker Compose-based homelab split into independent, purpose-built stacks. All stacks connect through a shared `public-net` Docker network and are exposed via a centralised Traefik reverse proxy with a Cloudflare Tunnel for external access.

---

## Architecture Overview

```mermaid
flowchart TD
    Internet(["Internet"]) --> CF["Cloudflare Tunnel<br/>(cloudflared)"]
    CF --> Traefik["Traefik<br/>(reverse proxy, HTTP :80)"]

    subgraph publicnet["public-net (external Docker network)"]
        Homepage["Homepage<br/>homepage.$DOMAIN"]
        Uptime["Uptime Kuma<br/>uptime.$DOMAIN"]
        Komodo["Komodo<br/>:9120"]
        Grafana["Grafana<br/>analytics.$DOMAIN"]
        N8N["n8n<br/>automation.$DOMAIN"]
        Jellyfin["Jellyfin<br/>watch.$DOMAIN"]
        Seerr["Seerr<br/>media.$DOMAIN"]
        Panel["Pelican Panel<br/>pelican.$DOMAIN"]
        Wings["Pelican Wings<br/>wings.$DOMAIN"]
    end

    Traefik --> Homepage
    Traefik --> Uptime
    Traefik --> Komodo
    Traefik --> Grafana
    Traefik --> N8N
    Traefik --> Jellyfin
    Traefik --> Seerr
    Traefik --> Panel
    Traefik --> Wings
```

> `$DOMAIN` refers to the `DOMAIN` variable configured per stack — see each stack's Configuration Variables table.

---

## Stacks

| Stack | Services | README |
|-------|----------|--------|
| [`ingress`](stacks/ingress/) | Traefik, Cloudflared, docker-socket-proxy | [→](stacks/ingress/README.md) |
| [`management`](stacks/management/) | Komodo (Core, Periphery, MongoDB) | [→](stacks/management/README.md) |
| [`monitoring`](stacks/monitoring/) | Homepage, Uptime Kuma, Grafana, Loki, Alloy, docker-socket-proxy | [→](stacks/monitoring/README.md) |
| [`medialab`](stacks/medialab/) | Jellyfin, Seerr, Prowlarr, Radarr, Sonarr, Bazarr, SABnzbd | [→](stacks/medialab/README.md) |
| [`automation`](stacks/automation/) | n8n, Ollama, docker-socket-proxy | [→](stacks/automation/README.md) |
| [`pelican`](stacks/pelican/) | Pelican panel + wings, MariaDB, Redis | [→](stacks/pelican/README.md) |

---

## Network Topology

| Network | Type | Purpose |
|---------|------|---------|
| `public-net` | External (shared) | Cross-stack connectivity; Traefik discovers containers here |
| `ingress-net` | Internal bridge | Traefik ↔ docker-socket-proxy (isolated) |
| `management-net` | Bridge | Komodo Core ↔ Periphery ↔ MongoDB |
| `monitoring-net` | Bridge | Monitoring-stack internal services (incl. Loki, Alloy, Grafana) |
| `media-net` | Bridge | Media-stack internal services |
| `automation-net` | Bridge | Automation-stack internal services |
| `pelican-net` | Bridge | Pelican-stack internal services |

> **Note:** `public-net` must be created before starting any stack:
> ```bash
> docker network create public-net
> ```

---

## Port Allocation

| Range | Purpose | Access |
|-------|---------|--------|
| `80` | Traefik HTTP entrypoint | Public, via Cloudflare Tunnel |
| `${TAILSCALE_IP}:81` | Traefik dashboard | Tailscale only |
| `${TAILSCALE_IP}:10000–10050` | Reserved for internal/private services (operational back-ends with no built-in auth) | Tailscale only — bound to the host's Tailscale IP |

Services in the `10000–10050` range are back-office tools (e.g. Prowlarr, Radarr, Sonarr, Bazarr, SABnzbd in the `medialab` stack — see [`stacks/medialab/README.md`](stacks/medialab/README.md)) that must never be reachable from the public internet. This range is reserved so any future private service has a predictable, non-conflicting port to bind to.

> **Enforcement:** these ports are published as `${TAILSCALE_IP}:<port>:<container-port>` (set `TAILSCALE_IP` in `stacks/.env`, from `tailscale ip -4`), so they are reachable from the tailnet only — never from the LAN or internet. Start Tailscale before the stacks, otherwise Docker cannot bind the address. Private services are also kept off `public-net`.

---

## Deferred Recommendations

The infrastructure audit in [RECOMMENDATIONS.md](RECOMMENDATIONS.md) identified an item that is intentionally **not** being implemented right now:

| Item | Recommendation | Why deferred |
|------|-----------------|---------------|
| Secrets Manager | [REC-02](RECOMMENDATIONS.md#rec-02-implement-a-secrets-manager) | Secrets stay in gitignored `.env` files on disk for now. Revisit if the host becomes shared/multi-tenant or compliance requirements change. |

All other recommendations are tracked as issues in the GitHub repository.

---

## Storage Layout

| Type | Host Path | Purpose |
|------|-----------|---------|
| SSD (OS) | `/srv/appdata` | App config, databases, certificates |
| HDD | `/mnt/storage` | Media, backups, game server assets |

Paths come from the global `stacks/.env`:
- `APPDATA` → app config/state, stored per stack as `$APPDATA/<stack>/<service>`
- `STORAGE` → bulk data (media, downloads), e.g. `$STORAGE/media`, `$STORAGE/medialab/downloads`
- `LOGGING` → host log directory, mounted read-only into Alloy only
- `BACKUPS` → backup target

Logging is centralised: containers log to stdout/stderr, and Alloy ships everything to Loki (see [monitoring](stacks/monitoring/README.md#logging-policy)).

---

## Quick Start

### Prerequisites

- Docker + Docker Compose v2
- `make` (standard on Linux/macOS)
- A domain managed through Cloudflare

### 1. Create the shared network

```bash
docker network create public-net
```

### 2. Bootstrap (once, on the server)

Needs Docker + Compose v2, git, openssl and Tailscale. This clones the repo to `/etc/komodo/repos/infrastructure`, creates the gitignored `.env` files Komodo itself needs (with random secrets), prepares data directories and starts the `management` stack:

```bash
export DOMAIN=example.com            # TAILSCALE_IP is detected from `tailscale ip -4`
sudo -E ./scripts/bootstrap.sh       # or curl the script from GitHub and pipe it to `sudo -E bash`
```

### 3. Let Komodo take over

Komodo is reachable at `http://<tailscale-ip>:9120` (and `https://management.<domain>` once ingress is up). Create one Resource Sync pointing at `stacks/management/config/komodo`; it declares the server, this repo and every stack except `management`. Paste each stack's environment variables (from its `.env.example`) into the stack's Environment field in Komodo. Details: [management README](stacks/management/README.md).

### Useful commands (without Komodo)

```bash
docker compose -f stacks/<name>/compose.yaml --env-file stacks/.env --env-file stacks/<name>/.env up -d
docker compose -f stacks/<name>/compose.yaml --env-file stacks/.env --env-file stacks/<name>/.env logs -f
```
