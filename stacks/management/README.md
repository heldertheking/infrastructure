# Stack: management

Komodo — infrastructure management for the homelab (Core UI/API, Periphery agent, MongoDB). It deploys and updates every other stack from this repo.

## Services

| Service | Image | Purpose |
|---------|-------|---------|
| `core` | `ghcr.io/moghtech/komodo-core` | Web UI + API. Entrypoints: `management.$DOMAIN` (Traefik/Cloudflare) **and** `${TAILSCALE_IP}:9120` (Tailscale) |
| `periphery` | `ghcr.io/moghtech/komodo-periphery` | Agent with Docker socket access; connects outbound to Core over `management-net` |
| `mongo` | `mongo` | Komodo database (internal to `management-net`) |

Only `core` is on `public-net`; MongoDB and Periphery are unreachable from other stacks. This is the only stack **not** managed by Komodo: it is started by hand so Komodo never restarts itself.

## First-time setup

On the server (Docker, Compose v2, git, openssl, Tailscale installed):

```bash
export DOMAIN=example.com        # TAILSCALE_IP is read from `tailscale ip -4`
sudo -E ./scripts/bootstrap.sh
```

[`scripts/bootstrap.sh`](../../scripts/bootstrap.sh) is idempotent. It:

1. clones this repo to `/etc/komodo/repos/infrastructure` (the path Komodo uses for the linked repo `infrastructure`);
2. creates `stacks/.env` and `stacks/management/.env` (gitignored), filling every `__GENERATE__` with a random secret, and backs them up to `/etc/komodo/env-backup/` (Komodo manages the same checkout and a re-clone would delete untracked files);
3. creates `public-net` and the data directories with the right owners (Prometheus, Loki, Grafana);
4. starts the stack and prints the Komodo login.

### Hand over to Komodo

1. Open `http://<tailscale-ip>:9120` and log in with the printed admin credentials.
2. Create **one** Resource Sync: *Syncs → New* → name `homelab-sync`, git provider `github.com`, repo `heldertheking/infrastructure`, branch `master`, resource path `stacks/management/config/komodo`. Open it and **Execute** the pending changes after reviewing the diff.
   It creates the server `homelab` (the Periphery already connects as `homelab`), the repo `infrastructure`, and the stacks `ingress`, `monitoring`, `medialab`, `automation` and `pelican`. `management` is deliberately not declared.
3. Create the values the sync references, once, in *Settings → Variables*: the global values `APPDATA`, `STORAGE`, `LOGGING`, `BACKUPS`, `TZ`, `DOMAIN`, `TAILSCALE_IP` (copy them from [`../.env.example`](../.env.example)) and every secret (flag the secrets *secret*): `CF_TUNNEL_TOKEN`, `GF_ADMIN_PASSWORD`, `HC_PING_UUID` (may be empty), `PELICAN_DB_ROOT_PASSWORD`, `PELICAN_DB_PASSWORD`, and all `HOMEPAGE_VAR_*` listed in [`stacks/monitoring/.env.example`](../monitoring/.env.example). A variable that does not exist is **not** reported by Komodo: the literal `[[NAME]]` ends up in the stack's `.env` and Compose fails with e.g. `undefined volume [[APPDATA]]/...`. Each stack's `environment` in `resources.toml` lists `NAME=[[NAME]]` lines, which Komodo resolves into the stack's `.env` on deploy. Do this **before** executing the sync.
4. Deploy `ingress` first, then the rest.
5. Optional, for instant updates: add the webhook URLs shown on the sync, repo and stacks to GitHub (*Settings → Webhooks*). Without them, pull and deploy from the UI.

The `environment` of each stack is part of the sync, so a stack's environment can only be changed in `resources.toml` and the Variables, not by editing it in the stack's UI (the next sync would revert it). Review the sync diff before executing: it must show `[[NAME]]` references, never secret values.

### Updates

- Stacks with `auto_update = true` redeploy when newer images are published (this replaces Watchtower). `ingress` only polls and shows the update; deploy it by hand.
- Repo changes reach the host when the GitHub webhook fires, or when you press *Pull* on the repo / *Deploy* on a stack. Komodo does not poll git on its own.

## Recovery

Komodo has two entrypoints: `https://management.$DOMAIN` and `http://<tailscale-ip>:9120`. If `ingress` breaks, use the Tailscale one to fix it. If Komodo itself breaks:

```bash
cd /etc/komodo/repos/infrastructure
docker compose -f stacks/management/compose.yaml --env-file stacks/.env --env-file stacks/management/.env up -d
```

## Security

Komodo can control the Docker socket, so it is effectively root on the host:

- Sign-up is disabled (`KOMODO_DISABLE_USER_REGISTRATION=true`); only the init admin exists.
- Browser terminals are disabled (`PERIPHERY_DISABLE_TERMINALS`, `PERIPHERY_DISABLE_CONTAINER_TERMINALS`).
- Compose refuses to start if the DB password, JWT secret or webhook secret are unset.
- Put a [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) policy on `management.<domain>` in the Zero Trust dashboard.

## Configuration

Variables are in [`.env.example`](.env.example) (extends the global `stacks/.env.example`). Values set to `__GENERATE__` are replaced with random secrets by `scripts/bootstrap.sh`. Sync definitions live in [`config/komodo/resources.toml`](config/komodo/resources.toml).
