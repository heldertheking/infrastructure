# Stack: ingress

Handles all inbound traffic routing and external connectivity.

## Services

| Service | Image | Purpose |
|---------|-------|---------|
| `traefik` | `traefik:latest` | Reverse proxy — routes HTTP traffic to services on `public-net` via Docker labels |
| `docker-proxy` | `tecnativa/docker-socket-proxy` | Read-only Docker API proxy — Traefik discovers containers without direct socket access |
| `cloudflare` | `cloudflare/cloudflared:latest` | Cloudflare Tunnel — exposes the homelab externally without opening firewall ports |

### Interactions

```mermaid
flowchart LR
    Internet(["Internet"]) --> CF["cloudflared"]
    CF -->|public-net| Traefik["traefik"]
    Traefik -->|ingress-net| Proxy["docker-proxy"]
    Proxy --> Socket[("/var/run/docker.sock<br/>(read-only)")]
    Traefik -->|public-net| Services["service containers<br/>(via Docker labels)"]
```

Traefik reads container labels from `public-net` through the socket proxy (`tcp://docker-proxy:2375`). Dynamic configuration (middlewares, TLS, etc.) lives in the repo: static config in `config/traefik/traefik.yaml`, dynamic config (middlewares, TLS, …) in `config/traefik/dynamic/`. The whole `config/traefik/` directory is mounted read-only at `/etc/traefik`; Traefik reloads dynamic files automatically.

## Prerequisites

- Docker network `public-net` must exist: `docker network create public-net`
- A Cloudflare Tunnel token (generated in the Cloudflare Zero Trust dashboard)
- Domain managed in Cloudflare

## Setup

Deployed by Komodo (see [Komodo & GitOps](../../docs/komodo.md)). The stack's `environment` is declared in [`resources.toml`](../management/config/komodo/resources.toml) as `NAME=[[NAME]]` lines; the values are Komodo Variables (list: [configuration](../../docs/configuration.md#komodo-variables)). Never edit the Environment field in the Komodo UI.

Without Komodo, from the repo checkout:

```bash
cp stacks/.env.example stacks/.env && cp stacks/ingress/.env.example stacks/ingress/.env   # edit both
docker compose -f stacks/ingress/compose.yaml --env-file stacks/.env --env-file stacks/ingress/.env up -d
```

## Configuration Variables

Uses the global variables from [`../.env.example`](../.env.example). Stack-specific variables are in [`.env.example`](.env.example):

| Variable | Description | Example |
|----------|-------------|---------|
| `CF_TUNNEL_TOKEN` | Cloudflare Tunnel token | *(secret — never commit)* |

## Exposed Ports

| Port | Service | Purpose |
|------|---------|---------|
| `80` | Traefik | HTTP entrypoint |
| `${TAILSCALE_IP}:81` | Traefik | Dashboard (unauthenticated — bound to the Tailscale IP only) |
