# Komodo & GitOps

[Komodo](https://komo.do) deploys every stack from this repository. Git holds the **what** (compose files, configs, the list of stacks); Komodo holds the **values** (domain, Tailscale IP, secrets) as Variables.

```mermaid
flowchart LR
    classDef git fill:#fff3d6,stroke:#d19a1f,color:#3a2a00
    classDef komodo fill:#fde6e6,stroke:#d04f4f,color:#451212
    classDef host fill:#e3f6e8,stroke:#2f9e57,color:#0b3b1d

    repo[("Git repository<br/>compose.yaml, config/**,<br/>resources.toml")]:::git
    vars[("Komodo Variables<br/>DOMAIN, TAILSCALE_IP,<br/>secrets")]:::komodo
    sync["Resource Sync<br/>homelab-sync"]:::komodo
    stack["Stack definition<br/>environment = NAME=[[NAME]]"]:::komodo
    env[".env (generated)"]:::host
    up["docker compose up -d"]:::host

    repo -- "resources.toml" --> sync --> stack
    vars -- "resolve [[NAME]]" --> env
    stack --> env --> up
    repo -- "compose + config files" --> up
```

## What is managed by what

| Thing | Managed by | Changed by |
|-------|-----------|------------|
| `management` stack (Komodo itself) | `scripts/bootstrap.sh`, by hand | edit repo, run `docker compose` on the host |
| Server `homelab`, repo `infrastructure`, the six other stacks, the sync itself | Resource Sync (`resources.toml`) | edit `resources.toml`, push, **Pull** the sync, **Execute** |
| Stack environment (which variables a stack gets) | Resource Sync (`environment` in `resources.toml`) | edit `resources.toml` |
| Variable **values** (domain, IP, secrets) | Komodo UI, *Settings → Variables* | the UI only (never git) |

`management` is deliberately not in the sync, so Komodo can never restart or modify itself.

## First-time setup (new host)

On the server (Docker, Compose v2, git, openssl, Tailscale installed):

```bash
export DOMAIN=example.com        # TAILSCALE_IP is read from `tailscale ip -4`
sudo -E ./scripts/bootstrap.sh
```

[`scripts/bootstrap.sh`](../scripts/bootstrap.sh) is idempotent and:

1. clones this repo to `/etc/komodo/repos/infrastructure` (the path Komodo uses for the linked repo);
2. creates `stacks/.env` and `stacks/management/.env` (gitignored) with random secrets, and backs them up to `/etc/komodo/env-backup/`;
3. creates `public-net` and the data directories with the right owners (Prometheus `65534`, Loki `10001`, Grafana `472`);
4. starts the `management` stack and prints the login.

Then, in the Komodo UI (`http://<tailscale-ip>:9120`):

```mermaid
flowchart TD
    A["1. Create the Variables<br/>Settings → Variables"] --> B["2. Create ONE Resource Sync<br/>homelab-sync, path stacks/management/config/komodo"]
    B --> C["3. Review the diff<br/>must show [[NAME]], never real values"]
    C --> D["4. Execute"]
    D --> E["5. Deploy ingress first"]
    E --> F["6. Deploy the other stacks"]
```

1. **Variables** (all of them, *before* the sync). The full list is in [configuration.md](configuration.md#komodo-variables). Flag every secret as *secret*; `DOMAIN` and `TAILSCALE_IP` can stay plain.
   A variable that does not exist is **not** an error: the literal `[[NAME]]` ends up in the stack's `.env` and Compose fails with something like `undefined volume [[APPDATA]]/...`. Check the spelling.
2. **Resource Sync**: *Syncs → New*: name `homelab-sync`, git provider `github.com`, repo `heldertheking/infrastructure`, branch `master`, resource path `stacks/management/config/komodo`.
3. **Review the diff.** Each stack's `environment` must show `NAME=[[NAME]]` lines.
4. **Execute.** It creates server, repo and stacks; the stacks do not run yet.
5. **Deploy `ingress`**, then `monitoring`, `medialab`, `automation`, `pelican`, `home-assistant` (the `after` ordering is declared, but deploy by hand the first time and watch each one come up).

## Day-to-day

| I want to… | Do this |
|------------|---------|
| change a compose file or a config file | push to `master`; in Komodo **Pull** the `infrastructure` repo and **Deploy** the stack (or let the webhook do it) |
| change a config file that is only bind-mounted (Alloy, Loki, Prometheus, Traefik static config) | after the Pull, **restart that container**: Compose does not notice a changed bind-mounted file |
| add or change a variable value | Komodo *Settings → Variables*, then **Deploy** the stacks that use it (values are read at deploy time) |
| add a variable to a stack | add `NAME=[[NAME]]` to the stack's `environment` in `resources.toml`, create the Variable, push, Pull + Execute the sync, Deploy |
| add a new stack | follow [stack conventions](stack-and-service-definition.md#adding-a-stack) |
| update images | automatic for stacks with `auto_update = true`; `ingress` shows the update and you press **Deploy** |

> **Never edit a stack's Environment field in the Komodo UI.** It is part of the sync: the next Execute would revert it (and an *empty* field in `resources.toml` would erase it).

### Webhooks (optional)

Without webhooks Komodo does not poll git: you press **Pull**/**Deploy**. For instant updates, add the webhook URLs shown on the sync, the repo and the stacks to GitHub (*Settings → Webhooks*, content type JSON, secret = `KOMODO_WEBHOOK_SECRET` from `stacks/management/.env`).

## Updates policy

| Stack | `auto_update` | `poll_for_updates` | Why |
|-------|---------------|--------------------|-----|
| `ingress` | no | yes | if Traefik/cloudflared break, that is how you reach everything; update it consciously |
| `monitoring`, `medialab`, `automation`, `pelican`, `home-assistant` | yes | yes | redeploy when a newer image is published |
| `management` | n/a | n/a | not managed by Komodo |

## Two ways in

Komodo is reachable at `https://management.$DOMAIN` (Traefik + Cloudflare) **and** `http://<tailscale-ip>:9120`. If `ingress` breaks, use the Tailscale address to fix it. Put a [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) policy on `management.$DOMAIN`.

## Recovery

If Komodo itself is broken or unreachable:

```bash
cd /etc/komodo/repos/infrastructure
docker compose -f stacks/management/compose.yaml \
  --env-file stacks/.env --env-file stacks/management/.env up -d
```

If the `.env` files are gone (a re-clone deletes untracked files), restore them from `/etc/komodo/env-backup/stacks/`.

If a stack won't deploy, run Compose by hand to see the real error, with the values from the Variables:

```bash
cd /etc/komodo/repos/infrastructure/stacks/<name>
docker compose config        # uses the .env Komodo wrote
```

### What survives what

```mermaid
flowchart TB
    classDef ok fill:#e3f6e8,stroke:#2f9e57,color:#0b3b1d
    classDef warn fill:#fff3d6,stroke:#d19a1f,color:#3a2a00
    classDef bad fill:#fde6e6,stroke:#d04f4f,color:#451212

    a["Komodo crashes"]:::warn --> a1["All containers keep running.<br/>Restart with the recovery command."]:::ok
    b["Core database lost"]:::warn --> b1["Containers keep running.<br/>Re-create the sync and Variables."]:::warn
    c["ingress breaks"]:::warn --> c1["Use http://tailscale-ip:9120<br/>and redeploy ingress."]:::ok
    d["Host rebuilt"]:::bad --> d1["Restore /srv/appdata and /mnt/storage,<br/>run bootstrap.sh, redo the sync."]:::warn
```
