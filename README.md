# Homelab Infrastructure

A single-host homelab described entirely as code: seven Docker Compose stacks, deployed and kept up to date by [Komodo](https://komo.do) straight from this repository. Public access goes through a Cloudflare Tunnel and Traefik; everything private is reachable only over Tailscale.

```mermaid
flowchart LR
    classDef ext fill:#e8eefc,stroke:#4c6fd1,color:#102040
    classDef edge fill:#fff3d6,stroke:#d19a1f,color:#3a2a00
    classDef app fill:#e3f6e8,stroke:#2f9e57,color:#0b3b1d
    classDef obs fill:#f1e6fb,stroke:#8a4fd0,color:#2a1245
    classDef mgmt fill:#fde6e6,stroke:#d04f4f,color:#451212

    users(["Users"]):::ext --> cf["Cloudflare Tunnel"]:::edge --> traefik["Traefik"]:::edge
    traefik --> apps["medialab · automation · pelican<br/>home-assistant"]:::app
    traefik --> obs["monitoring<br/>Homepage · Grafana · Kuma"]:::obs
    me(["You"]):::ext -- "Tailscale" --> komodo["Komodo"]:::mgmt
    git[("GitHub")]:::ext --> komodo
    komodo -- "deploys" --> traefik & apps & obs
```

## Stacks

| Stack                                      | Services                                                                     | Docs                                      |
|--------------------------------------------|------------------------------------------------------------------------------|-------------------------------------------|
| [`ingress`](stacks/ingress/)               | Traefik, cloudflared, docker-socket-proxy                                    | [README](stacks/ingress/README.md)        |
| [`management`](stacks/management/)         | Komodo (Core, Periphery, MongoDB)                                            | [README](stacks/management/README.md)     |
| [`monitoring`](stacks/monitoring/)         | Homepage, Uptime Kuma, Grafana, Loki, Prometheus, Alloy, docker-socket-proxy | [README](stacks/monitoring/README.md)     |
| [`medialab`](stacks/medialab/)             | Jellyfin, Seerr, Prowlarr, Radarr, Sonarr, Bazarr, SABnzbd                   | [README](stacks/medialab/README.md)       |
| [`automation`](stacks/workflow/)         | n8n, Ollama, docker-socket-proxy                                             | [README](stacks/workflow/README.md)     |
| [`email`](stacks/email/)                   | Mailu (frp inbound, Brevo outbound), Brevo quota exporter                    | [README](stacks/email/README.md)          |
| [`pelican`](stacks/pelican/)               | Pelican panel + wings, MariaDB, Redis                                        | [README](stacks/pelican/README.md)        |
| [`home-assistant`](stacks/home-assistant/) | Home Assistant (host network, Bluetooth, Zigbee/Z-Wave ready)                | [README](stacks/home-assistant/README.md) |

## Principles

- **Everything in git.** Compose files and service configuration (Traefik, Loki, Alloy, Prometheus, Grafana dashboards, Homepage) live in `stacks/<stack>/`. State lives in `/srv/appdata`, bulk data in `/mnt/storage`.
- **No secrets in git.** Values and secrets are Komodo Variables; stacks reference them as `[[NAME]]`.
- **One logging path.** Container stdout → Alloy → Loki → Grafana. No app writes log files.
- **Private by default.** Only Traefik's port 80 is published. Private ports bind to the Tailscale IP.
- **Komodo manages everything except itself.** The `management` stack is started by hand, so it can never restart itself.

## Documentation

|                                                                     |                                                                          |
|---------------------------------------------------------------------|--------------------------------------------------------------------------|
| [Architecture](docs/architecture.md)                                | system, network, request, observability, deployment and storage diagrams |
| [Komodo & GitOps](docs/komodo.md)                                   | bootstrap, sync, day-to-day workflow, recovery                           |
| [Configuration](docs/configuration.md)                              | every variable, Komodo Variable, path, port and config file              |
| [Security](docs/security.md)                                        | exposure map, hardening, open to-dos                                     |
| [Stack & service conventions](docs/stack-and-service-definition.md) | how to add a service or a stack                                          |
| [Troubleshooting](docs/troubleshooting.md)                          | real incidents and their fixes                                           |

## Quick start

Prerequisites: a Linux host with Docker + Compose v2, git, openssl and [Tailscale](https://tailscale.com); a domain on Cloudflare with a tunnel token.

```bash
# 1. on the server, once: clone, create Komodo's secrets, prepare data dirs, start Komodo
export DOMAIN=example.com            # TAILSCALE_IP is detected from `tailscale ip -4`
sudo -E ./scripts/bootstrap.sh
```

```text
# 2. in Komodo (http://<tailscale-ip>:9120)
   a. Settings → Variables: create the variables listed in docs/configuration.md
   b. Syncs → New "homelab-sync" on stacks/management/config/komodo → review diff → Execute
   c. Deploy ingress, then monitoring, medialab, automation, pelican
```

Full walkthrough: [docs/komodo.md](docs/komodo.md#first-time-setup-new-host).

### Without Komodo

Each stack is a plain Compose project. With `stacks/.env` and `stacks/<name>/.env` created from the `.env.example` files:

```bash
docker compose -f stacks/<name>/compose.yaml \
  --env-file stacks/.env --env-file stacks/<name>/.env up -d
```

## Network topology

| Network                                                           | Purpose                                                       |
|-------------------------------------------------------------------|---------------------------------------------------------------|
| `public-net` (external)                                           | everything Traefik routes to, cloudflared, Komodo Core, Alloy |
| `ingress-net`                                                     | Traefik ↔ docker-socket-proxy                                 |
| `management-net`                                                  | Komodo Core ↔ Periphery ↔ MongoDB                             |
| `monitoring-net` · `media-net` · `automation-net` · `pelican-net` | stack internals                                               |

`public-net` is created by `scripts/bootstrap.sh`. Details and diagram: [architecture](docs/architecture.md#2-networks).

## Ports

| Binding                       | Service                                                         | Access                        |
|-------------------------------|-----------------------------------------------------------------|-------------------------------|
| `80`                          | Traefik                                                         | public, via Cloudflare Tunnel |
| `${TAILSCALE_IP}:81`          | Traefik dashboard                                               | tailnet only                  |
| `${TAILSCALE_IP}:9120`        | Komodo                                                          | tailnet only                  |
| `${TAILSCALE_IP}:10000–10050` | private services (Prowlarr, Radarr, Sonarr, Bazarr, SABnzbd, …) | tailnet only                  |

## Storage

| Type      | Path                        | Purpose                                             |
|-----------|-----------------------------|-----------------------------------------------------|
| SSD (OS)  | `/srv/appdata` (`$APPDATA`) | app config, databases, `$APPDATA/<stack>/<service>` |
| HDD       | `/mnt/storage` (`$STORAGE`) | media library, downloads, backups                   |
| Host logs | `/var/log` (`$LOGGING`)     | read-only, Alloy only                               |
