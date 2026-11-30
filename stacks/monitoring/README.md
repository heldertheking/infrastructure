# Stack: monitoring

Dashboard, uptime tracking, and log aggregation/visualisation (Loki + Alloy + Grafana).

## Services

| Service | Image | Purpose |
|---------|-------|---------|
| `homepage` | `ghcr.io/gethomepage/homepage:latest` | Customisable homelab dashboard |
| `uptime-kuma` | `louislam/uptime-kuma:2` | Service uptime monitoring with alerting |
| `loki` | `grafana/loki:3` | Log aggregation and storage backend (256 MB limit, 30-day retention) |
| `prometheus` | `prom/prometheus:latest` | Metrics storage (512 MB limit, 30-day retention); receives host and Traefik metrics from Alloy via remote_write |
| `alloy` | `grafana/alloy:latest` | Single telemetry agent — container logs (Docker API) and optional host log files to Loki; host metrics (built-in node exporter) and Traefik metrics to Prometheus (256 MB limit) |
| `grafana` | `grafana/grafana:latest` | Dashboards and log exploration (public, admin-gated; Loki datasource is provisioned) |
| `docker-proxy-monitoring` | `tecnativa/docker-socket-proxy` | Read-only Docker API proxy used by Alloy for container discovery |

### Interactions

```mermaid
flowchart LR
    Homepage["homepage"] -->|"public-net → homepage.$DOMAIN"| Traefik["Traefik"]
    Homepage -->|"read-only"| Storage[("$STORAGE<br/>disk widget")]

    UptimeKuma["uptime-kuma"] -->|"public-net → uptime.$DOMAIN"| Traefik
    UptimeKuma -->|ping| Healthchecks["Healthchecks.io<br/>HC_PING_UUID"]

    Alloy["alloy"] -->|"push logs"| Loki["loki :3100"]
    Alloy -->|"container discovery"| DockerProxy["docker-proxy-monitoring"]
    Alloy -->|"read-only"| HostLogs[("$LOGGING")]
    DockerProxy -.-> Socket[("Docker socket")]

    Grafana["grafana"] -->|"query"| Loki
    Grafana -->|"public-net → analytics.$DOMAIN"| Traefik
```

## Prerequisites

- `public-net` must exist: `docker network create public-net`
- `HC_PING_UUID` is a [Healthchecks.io](https://healthchecks.io) check UUID used as a dead-man's switch for Uptime Kuma
- Homepage widget secrets (`HOMEPAGE_VAR_*`) must be set in `stacks/monitoring/.env`

## Setup

Deployed by Komodo (see [management](../management/README.md)). In the stack's **Environment** field in Komodo, paste the global block from [`../.env.example`](../.env.example) followed by this stack's [`.env.example`](.env.example) and fill in the values (generate passwords with `openssl rand -hex 24`).

Without Komodo, from the repo checkout:

```bash
cp stacks/.env.example stacks/.env && cp stacks/monitoring/.env.example stacks/monitoring/.env   # edit both
docker compose -f stacks/monitoring/compose.yaml --env-file stacks/.env --env-file stacks/monitoring/.env up -d
```

## Configuration

Service configuration lives in version control under [`config/`](config/) and is bind-mounted read-only into the containers:

| Path | Service | Purpose |
|------|---------|---------|
| `config/loki/loki.yaml` | `loki` | Schema, storage, retention |
| `config/alloy/alloy.alloy` | `alloy` | Docker discovery, host log scraping, Loki forwarding |
| `config/homepage/` | `homepage` | Dashboard config; secrets and the domain are injected as `{{HOMEPAGE_VAR_*}}` env vars (never hard-code them) |
| `config/prometheus/prometheus.yml` | `prometheus` | Global settings only; Alloy pushes metrics, nothing is scraped here |
| `config/grafana/provisioning/` | `grafana` | Provisioned datasources (Loki, Prometheus) and the dashboard provider |
| `config/grafana/dashboards/` | `grafana` | Dashboards as JSON (see below) |

Runtime state (databases, Loki chunks, Grafana data) is stored under `$APPDATA/monitoring/<service>`.

## Configuration Variables

Uses the global variables from [`../.env.example`](../.env.example) (`APPDATA`, `STORAGE`, `LOGGING`, `TZ`, `DOMAIN`). Stack-specific variables are in [`.env.example`](.env.example):

| Variable | Description | Example |
|----------|-------------|---------|
| `HC_PING_UUID` | Healthchecks.io check UUID (dead-man's switch) | *(secret — never commit)* |
| `HOMEPAGE_VAR_*` | Widget API keys/IDs used in `config/homepage/services.yaml` | *(secret — never commit)* |
| `GF_ADMIN_USER` | Grafana admin username | `admin` |
| `GF_ADMIN_PASSWORD` | Grafana admin password | *(secret — never commit)* |

## Port Allocation

Loki, Alloy and the socket proxy are internal to `monitoring-net` and publish no host ports; Grafana is the single entry point.


| Port | Service | Notes |
|------|---------|-------|
| `80` (via Traefik) | Homepage, Uptime Kuma, Grafana | Public via `homepage.`, `uptime.`, `analytics.$DOMAIN` |

See [README.md → Port Allocation](../../README.md#port-allocation) for the homelab-wide `10000–10050` range.

## Logging policy

All logging goes through one path: **container stdout/stderr → Docker → Alloy → Loki → Grafana**. Containers in other stacks must not write their own log files to the host; they log to the console and Alloy picks them up automatically (labelled by `stack`, `service` and `container`). `$LOGGING` (typically `/var/log`) is only mounted into Alloy, read-only, for host-level logs.

## Dashboards

Provisioned from `config/grafana/dashboards/` (read-only in the UI, re-read every 30 s). To change one, edit it in Grafana, then *Share → Export → Save to file* and replace the JSON in the repo.

| Dashboard | Datasource | Shows |
|-----------|-----------|-------|
| **System overview** (home) | Prometheus | Uptime, CPU, memory, root disk, load, temperatures, per-filesystem usage, disk and network throughput |
| **Traefik** | Prometheus | Requests/s, 5xx rate, latency (avg/p95), responses by status, per-service and per-router traffic, service table with request/5xx counts, backend server up/down |
| **Logs** | Loki | Log volume and error-like lines by service, top services, searchable container logs (filter by stack/service/regex), host log files |

Metrics flow: Alloy (built-in node exporter + Traefik scrape) → `remote_write` → Prometheus → Grafana. Traefik metrics are enabled in `stacks/ingress/config/traefik/traefik.yaml` (`metrics.prometheus`) and scraped on `traefik:8080`, so Alloy is also attached to `public-net`.

> Prometheus runs as UID 65534: `chown 65534:65534 $APPDATA/monitoring/prometheus` before first start.
