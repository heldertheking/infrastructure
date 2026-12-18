# Architecture

Seven Docker Compose stacks on a single host, glued together by one shared network (`public-net`), one reverse proxy (Traefik) and one management plane (Komodo). Nothing is published on the host except Traefik's port 80 and a handful of ports bound to the Tailscale IP.

## 1. System overview

```mermaid
flowchart TB
    classDef ext fill:#e8eefc,stroke:#4c6fd1,color:#102040
    classDef edge fill:#fff3d6,stroke:#d19a1f,color:#3a2a00
    classDef app fill:#e3f6e8,stroke:#2f9e57,color:#0b3b1d
    classDef obs fill:#f1e6fb,stroke:#8a4fd0,color:#2a1245
    classDef mgmt fill:#fde6e6,stroke:#d04f4f,color:#451212
    classDef store fill:#eeeeee,stroke:#777,color:#222

    user(["Users"]):::ext
    admin(["You (admin)"]):::ext

    subgraph cloud["Cloudflare"]
        cf["DNS + Tunnel"]:::ext
    end
    ts["Tailscale (tailnet)"]:::ext

    subgraph host["Homelab host"]
        subgraph ingress["ingress"]
            cfd["cloudflared"]:::edge
            traefik["Traefik<br/>:80"]:::edge
            dproxy["docker-proxy"]:::edge
        end

        subgraph apps["Application stacks"]
            direction LR
            media["medialab<br/>Jellyfin, Seerr, *arr, SABnzbd"]:::app
            auto["automation<br/>n8n, Ollama"]:::app
            pel["pelican<br/>Panel, Wings, MariaDB, Redis"]:::app
            hass["home-assistant<br/>host network"]:::app
        end

        subgraph monitoring["monitoring"]
            home["Homepage"]:::obs
            kuma["Uptime Kuma"]:::obs
            graf["Grafana"]:::obs
            loki["Loki"]:::obs
            prom["Prometheus"]:::obs
            alloy["Alloy"]:::obs
        end

        subgraph management["management (started by hand)"]
            komodo["Komodo Core"]:::mgmt
            peri["Periphery"]:::mgmt
            mongo[("MongoDB")]:::mgmt
        end

        data[("/srv/appdata<br/>/mnt/storage")]:::store
    end

    gh[("GitHub repo<br/>heldertheking/infrastructure")]:::ext

    user --> cf --> cfd --> traefik
    traefik -. "labels via" .-> dproxy
    traefik --> media & auto & pel & hass & home & kuma & graf & komodo

    admin --> ts
    ts -- ":9120" --> komodo
    ts -- ":81 dashboard" --> traefik
    ts -- ":10000-10004" --> media

    alloy --> loki
    alloy --> prom
    graf --> loki
    graf --> prom

    komodo --- mongo
    komodo <--> peri
    peri -- "docker compose up" --> apps
    peri -- "docker compose up" --> monitoring
    peri -- "docker compose up" --> ingress
    gh -- "git pull" --> peri

    apps --> data
    monitoring --> data
    style cloud fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style host fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style ingress fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style apps fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style monitoring fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style management fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
```

Colour code: yellow = edge/ingress, green = applications, purple = observability, red = management plane, grey = storage, blue = things outside the host.

## 2. Networks

Each stack has a private bridge network for its internals. Only services that need to be reached through Traefik (or that need to reach another stack) join `public-net`.

```mermaid
flowchart LR
    classDef pub fill:#fff3d6,stroke:#d19a1f,color:#3a2a00
    classDef priv fill:#e3f6e8,stroke:#2f9e57,color:#0b3b1d

    subgraph pn["public-net (external, shared)"]
        direction TB
        t["traefik"]:::pub
        c["cloudflared"]:::pub
        kc["komodo core"]:::pub
        hp["homepage"]:::pub
        uk["uptime-kuma"]:::pub
        gr["grafana"]:::pub
        al["alloy<br/>(scrapes traefik:8080)"]:::pub
        n8["n8n"]:::pub
        jf["jellyfin"]:::pub
        se["seerr"]:::pub
        pp["pelican panel"]:::pub
        pw["pelican wings"]:::pub
    end

    subgraph ing["ingress-net"]
        t2["traefik"]:::priv --- dp["docker-proxy"]:::priv
    end
    subgraph mg["management-net"]
        kc2["core"]:::priv --- pe["periphery"]:::priv
        kc2 --- mo[("mongo")]:::priv
    end
    subgraph mo2["monitoring-net"]
        l["loki"]:::priv --- a2["alloy"]:::priv
        pr["prometheus"]:::priv --- a2
        g2["grafana"]:::priv --- l
        a2 --- dpm["docker-proxy-monitoring"]:::priv
    end
    subgraph me["media-net"]
        arr["prowlarr, radarr, sonarr,<br/>bazarr, sabnzbd"]:::priv --- j2["jellyfin / seerr"]:::priv
    end
    subgraph au["automation-net"]
        n2["n8n"]:::priv --- ol["ollama"]:::priv
        n2 --- dpa["docker-proxy-automation"]:::priv
    end
    subgraph pe2["pelican-net"]
        p2["panel"]:::priv --- db[("database")]:::priv
        p2 --- rd[("redis")]:::priv
        w2["wings"]:::priv --- p2
    end
    style pn fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style ing fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style mg fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style mo2 fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style me fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style au fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style pe2 fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
```

| Network | Created by | Members |
|---------|-----------|---------|
| `public-net` | `scripts/bootstrap.sh` (external) | everything Traefik routes to, cloudflared, Komodo Core, Alloy (for Traefik metrics) |
| `ingress-net` | ingress stack | Traefik, docker-proxy |
| `management-net` | management stack | Komodo Core, Periphery, MongoDB |
| `monitoring-net` | monitoring stack | Loki, Prometheus, Alloy, Grafana, Homepage, Uptime Kuma, docker-proxy-monitoring |
| `media-net` | medialab stack | all medialab services |
| `automation-net` | automation stack | n8n, Ollama, docker-proxy-automation |
| `pelican-net` | pelican stack | panel, wings, database, redis |

Databases, Loki, Prometheus, Ollama and the Docker socket proxies are on **private networks only**, so no other stack can reach them.

**Exception: Home Assistant** uses the host's network stack (`network_mode: host`) so it can discover LAN devices. It is on no Docker network at all; Traefik reaches it on the host through a file-provider route to `host.docker.internal:8123`.

## 3. How a request reaches a service

```mermaid
sequenceDiagram
    autonumber
    actor U as Browser
    participant CF as Cloudflare (edge)
    participant CD as cloudflared
    participant T as Traefik :80
    participant DP as docker-proxy
    participant S as Service (e.g. Grafana)

    Note over T,DP: Startup / on every container change
    T->>DP: list containers + labels (read-only API)
    DP-->>T: Host(`analytics.$DOMAIN`) -> grafana:3000

    U->>CF: https://analytics.$DOMAIN
    CF->>CD: through the outbound tunnel
    CD->>T: http://traefik:80 (public-net)
    T->>T: match Host rule
    T->>S: forward (public-net)
    S-->>U: response (same path back)
```

TLS ends at Cloudflare. No router port is forwarded: cloudflared dials **out** to Cloudflare. Traefik only routes containers that carry `traefik.enable=true` **and are healthy**: a container whose healthcheck is failing is silently skipped (see [troubleshooting](troubleshooting.md#a-service-returns-404-from-traefik)).

### Routes

| Hostname | Service | Stack |
|----------|---------|-------|
| `homepage.$DOMAIN` | Homepage | monitoring |
| `uptime.$DOMAIN` | Uptime Kuma | monitoring |
| `analytics.$DOMAIN` | Grafana | monitoring |
| `watch.$DOMAIN` | Jellyfin | medialab |
| `media.$DOMAIN` | Seerr | medialab |
| `automation.$DOMAIN` | n8n | automation |
| `pelican.$DOMAIN` | Pelican panel | pelican |
| `wings.$DOMAIN` | Pelican Wings | pelican |
| `home.$DOMAIN` | Home Assistant (file route to the host, see below) | home-assistant |
| `management.$DOMAIN` | Komodo | management |
| `mail.$DOMAIN` | Mailu web UI + webmail (`smtp.$DOMAIN` is **not** routed here: it points at the Oracle VPS for SMTP/IMAP via frp) | email |

## 4. Observability pipeline

One path for logs, one for metrics. Applications never write their own log files.

```mermaid
flowchart LR
    classDef src fill:#e3f6e8,stroke:#2f9e57,color:#0b3b1d
    classDef agent fill:#f1e6fb,stroke:#8a4fd0,color:#2a1245
    classDef store fill:#fff3d6,stroke:#d19a1f,color:#3a2a00
    classDef ui fill:#e8eefc,stroke:#4c6fd1,color:#102040

    subgraph sources["Sources"]
        direction TB
        cont["Container stdout/stderr"]:::src
        hostlog["Host logs<br/>/var/log/*.log"]:::src
        node["Host metrics<br/>CPU, RAM, disk, net"]:::src
        tr["Traefik metrics<br/>traefik:8080"]:::src
    end

    alloy{{"Alloy<br/>(single agent)"}}:::agent
    docker["docker-proxy-monitoring<br/>(read-only API)"]:::agent

    loki[("Loki<br/>30 d retention")]:::store
    prom[("Prometheus<br/>30 d retention")]:::store

    subgraph dash["Grafana dashboards"]
        direction TB
        d1["System overview"]:::ui
        d2["Traefik"]:::ui
        d3["Logs"]:::ui
    end

    cont --> docker --> alloy
    hostlog --> alloy
    node --> alloy
    tr --> alloy
    alloy -- "push logs" --> loki
    alloy -- "remote_write" --> prom
    loki --> d3
    prom --> d1
    prom --> d2
    style sources fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style dash fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
```

Logs are labelled `stack` (Compose project), `service`, `container` and `stream`. Host log files carry `job="host"`.

## 5. Deployment flow (GitOps)

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant GH as GitHub (master)
    participant K as Komodo Core
    participant P as Periphery
    participant D as Docker

    You->>GH: git push (compose / config change)
    alt webhook configured
        GH->>K: webhook (repo / stack / sync)
    else manual
        You->>K: Pull repo, then Deploy stack
    end
    K->>P: deploy stack "monitoring"
    P->>P: git pull /etc/komodo/repos/infrastructure
    P->>P: resolve [[VARIABLES]] -> write .env
    P->>D: docker compose up -d
    D-->>K: status, logs
    K-->>You: green / red in the UI
```

Stacks with `auto_update = true` additionally redeploy by themselves when a newer image is published (this replaced Watchtower). `ingress` only reports the update; you deploy it manually so the entrypoint is never replaced unattended.

## 6. Storage layout

```mermaid
flowchart TB
    classDef ssd fill:#e8eefc,stroke:#4c6fd1,color:#102040
    classDef hdd fill:#e3f6e8,stroke:#2f9e57,color:#0b3b1d
    classDef repo fill:#fff3d6,stroke:#d19a1f,color:#3a2a00

    subgraph ssd["SSD (OS) - $APPDATA = /srv/appdata"]
        a1["monitoring/{grafana,loki,prometheus,alloy,uptime-kuma}"]:::ssd
        a2["medialab/{jellyfin,seerr,prowlarr,radarr,sonarr,bazarr,sabnzbd}"]:::ssd
        a3["automation/{n8n,ollama}"]:::ssd
        a4["pelican/{panel,db,redis}"]:::ssd
        a6["home-assistant/config"]:::ssd
        a5["_archive/ (retired configs)"]:::ssd
    end

    subgraph hdd["HDD - $STORAGE = /mnt/storage"]
        s1["media/ (library)"]:::hdd
        s2["medialab/downloads/"]:::hdd
        s3["backups/ ($BACKUPS)"]:::hdd
    end

    subgraph repo["Git checkout - /etc/komodo/repos/infrastructure"]
        r1["stacks/*/compose.yaml"]:::repo
        r2["stacks/*/config/** (read-only mounts)"]:::repo
    end
    style ssd fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style hdd fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
    style repo fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
```

Rule of thumb: **configuration lives in the repo, state lives in `$APPDATA`, bulk data lives in `$STORAGE`**. App-generated configs that contain API keys (Radarr, Sonarr, Jellyfin, …) stay in `$APPDATA`.
