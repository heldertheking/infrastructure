# Stack: medialab

Full media acquisition and streaming stack — from indexing and downloading to transcoding and playback.

## Services

| Service | Image | Port | Purpose |
|---------|-------|------|---------|
| `jellyfin` | `lscr.io/linuxserver/jellyfin:latest` | 8096 | Media server with hardware transcoding via Intel iGPU |
| `seerr` | `ghcr.io/seerr-team/seerr:latest` | 5055 | Media request manager (Overseerr fork) |
| `prowlarr` | `lscr.io/linuxserver/prowlarr:latest` | 9696 | Indexer aggregator for Radarr/Sonarr |
| `radarr` | `lscr.io/linuxserver/radarr:latest` | 7878 | Movie collection manager |
| `sonarr` | `lscr.io/linuxserver/sonarr:latest` | 8989 | TV series collection manager |
| `bazarr` | `lscr.io/linuxserver/bazarr:latest` | 6767 | Subtitle management |
| `sabnzbd` | `lscr.io/linuxserver/sabnzbd:latest` | 8080 | Usenet download client |

### Service Dependency Graph

```mermaid
flowchart TD
    Seerr["seerr"] --> Radarr["radarr"]
    Seerr --> Sonarr["sonarr"]
    Prowlarr["prowlarr"] --> Radarr
    Prowlarr --> Sonarr
    Radarr --> SABnzbd["sabnzbd<br/>(downloads)"]
    Sonarr --> SABnzbd
    Radarr --> Bazarr["bazarr<br/>(subtitles for radarr + sonarr content)"]
    Sonarr --> Bazarr
    Bazarr --> Jellyfin["jellyfin<br/>(streams /media)"]
```

### Direct-Port Access

Prowlarr, Radarr, Sonarr, Bazarr, and SABnzbd are accessible directly on host ports `${TAILSCALE_IP}:10000–10004` (see Exposed Ports below); only Jellyfin and Seerr are on `public-net`. These ports fall within the `10000–10050` range reserved for internal/private services — see [configuration → Ports](../../docs/configuration.md#ports). They have no built-in authentication and must never be exposed to the LAN or internet; access is restricted by binding to the host's Tailscale IP (`TAILSCALE_IP` in the global `.env`).

## Prerequisites

- `public-net` exists (created by `scripts/bootstrap.sh`)
- Intel iGPU present for hardware transcoding (see `devices` in compose.yaml); remove the `devices` block and `group_add` if not available
- `PUID`/`PGID` should match the user that owns `$STORAGE/media` and `$STORAGE/medialab`

## Setup

Deployed by Komodo (see [Komodo & GitOps](../../docs/komodo.md)). The stack's `environment` is declared in [`resources.toml`](../management/config/komodo/resources.toml) as `NAME=[[NAME]]` lines; the values are Komodo Variables (list: [configuration](../../docs/configuration.md#komodo-variables)). Never edit the Environment field in the Komodo UI.

Without Komodo, from the repo checkout:

```bash
cp stacks/.env.example stacks/.env && cp stacks/medialab/.env.example stacks/medialab/.env   # edit both
docker compose -f stacks/medialab/compose.yaml --env-file stacks/.env --env-file stacks/medialab/.env up -d
```

## Configuration Variables

Uses the global variables from [`../.env.example`](../.env.example). Stack-specific variables are in [`.env.example`](.env.example). App config is stored under `$APPDATA/medialab/<service>`, downloads under `$STORAGE/medialab/downloads` and the media library under `$STORAGE/media`. Services log to stdout only; Alloy ships the logs to Loki. SABnzbd post-processing scripts live in `config/sabnzbd/scripts/` (mounted read-only at `/scripts`); the *arr and Jellyfin configs are app-generated and contain API keys, so they stay in `$APPDATA`.

| Variable | Description | Example |
|----------|-------------|---------|
| `PUID` | Host user ID for LinuxServer images | `1000` |
| `PGID` | Host group ID for LinuxServer images | `1000` |

## Exposed Ports

| Port | Service | Purpose |
|------|---------|---------|
| `10000` | Prowlarr | Indexer aggregator UI |
| `10001` | Radarr | Movie manager UI |
| `10002` | Sonarr | TV manager UI |
| `10003` | Bazarr | Subtitle manager UI |
| `10004` | SABnzbd | Usenet download client UI |
