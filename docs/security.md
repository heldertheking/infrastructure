# Security

## Exposure map

```mermaid
flowchart TB
    classDef pub fill:#fde6e6,stroke:#d04f4f,color:#451212
    classDef tail fill:#fff3d6,stroke:#d19a1f,color:#3a2a00
    classDef priv fill:#e3f6e8,stroke:#2f9e57,color:#0b3b1d
    classDef crit fill:#451212,stroke:#d04f4f,color:#ffffff

    inet(["Internet"]) --> cf["Cloudflare<br/>(TLS, optional Access policy)"]:::pub
    cf -- "outbound tunnel" --> traefik["Traefik :80"]:::pub
    traefik --> web["Web UIs behind Traefik<br/>Jellyfin, Seerr, n8n, Grafana, Homepage,<br/>Uptime Kuma, Pelican, Komodo"]:::pub

    tailnet(["Tailnet (you)"]) --> tsports["Tailscale-bound ports<br/>:9120 Komodo · :81 Traefik dashboard<br/>:10000-10004 arr + SABnzbd"]:::tail

    subgraph internal["No host port, private networks only"]
        db[("MariaDB, Redis, MongoDB")]:::priv
        obs["Loki, Prometheus, Alloy"]:::priv
        ollama["Ollama"]:::priv
        proxies["docker-socket-proxies"]:::priv
    end

    sock[("/var/run/docker.sock")]:::crit
    proxies -- "read-only subset" --> sock
    periphery["Komodo Periphery<br/>(full socket)"]:::crit --> sock
    wings["Pelican Wings<br/>(full socket)"]:::crit --> sock
    style internal fill:transparent,stroke:#8a8f98,stroke-dasharray:4 3
```

Red = reachable from the internet through Cloudflare. Yellow = reachable only from your tailnet. Green = not reachable from outside its own stack. Dark = effectively root on the host.

## What is in place

| Area | Measure |
|------|---------|
| Inbound | No router port-forwarding; cloudflared dials out. Only Traefik's port 80 is published. |
| Private services | arr apps, SABnzbd, Komodo and the Traefik dashboard are published as `${TAILSCALE_IP}:<port>`: tailnet only. The arr apps are not on `public-net`. |
| Docker socket | Traefik, Alloy and n8n use `tecnativa/docker-socket-proxy` with read-only endpoints (`POST=0`). Only Komodo Periphery and Pelican Wings mount the real socket, because managing containers is their job. |
| Privileges | `security_opt: no-new-privileges:true` on Traefik, cloudflared, the socket proxies, the monitoring stack (except Homepage), n8n, Ollama, Seerr, and the Pelican services. Loki and Prometheus run as non-root users. |
| Resources | Loki 256 MB, Prometheus 512 MB, Alloy 256 MB memory limits. |
| Komodo | Sign-up disabled, only the init admin exists; browser terminals disabled; Core refuses to start without DB password, JWT secret and webhook secret. |
| Secrets in git | none. `.env` files are gitignored; secrets are Komodo Variables; `bootstrap.sh` generates Komodo's own secrets with `openssl rand`. |
| Home Assistant | public at `home.$DOMAIN`: enable multi-factor authentication on every account. Runs with host networking (reachable on the LAN at `:8123`), `no-new-privileges`, and **AppArmor unconfined** so Bluetooth works through the host's D-Bus. |
| Homepage | config is read-only; API keys are injected as environment variables, never written in `services.yaml`. |
| Logging | one path (stdout → Alloy → Loki); no app writes log files to the host, so nothing leaks into world-readable files. |

## Things you should still do

1. **Cloudflare Access on `management.$DOMAIN`**: Komodo controls the Docker socket, i.e. root. Zero Trust → Access → Applications.
2. **Rotate any token that has been shown outside a password manager** (for example `CF_TUNNEL_TOKEN` after pasting it into a chat or screenshot): Zero Trust → Tunnels → Refresh token, update the Variable, redeploy `ingress`.
3. **Block port 80 from the LAN** if only the tunnel should reach Traefik (it is published on `0.0.0.0`):
   ```bash
   sudo ufw deny in on <lan-interface> to any port 80 proto tcp
   ```
   cloudflared reaches Traefik over `public-net`, so it is not affected.
4. **Keep Tailscale ACLs tight.** Anyone on the tailnet can reach the arr apps (no auth) and Komodo.
5. **Back up** `/etc/komodo/env-backup`, `$APPDATA` and the Komodo Variables (in your password manager). Git contains none of the secrets.

## Known, accepted trade-offs

| Trade-off | Why it is accepted |
|-----------|--------------------|
| Periphery and Wings have the full Docker socket | required for their function; mitigated by keeping Komodo off the public internet unauthenticated (Access policy) and Periphery's terminals disabled |
| Home Assistant: host network + `apparmor=unconfined` | required for LAN discovery and Bluetooth; the container is public, so keep it updated (`auto_update`) and use MFA |
| Some images use `latest` | updates are automatic by design (replaces Watchtower); roll back by pinning the tag in `compose.yaml` and pushing |
| Secrets live in Komodo's MongoDB | a dedicated secrets manager is out of scope for a single-host homelab; revisit if the host becomes shared |
