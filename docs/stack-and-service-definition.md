# Stack & service conventions

How things are laid out, so a new service looks like the existing ones and Komodo, Alloy, Traefik and Homepage pick it up without extra work.

## Repository layout

```text
.
├── README.md                       overview
├── docs/                           this documentation
├── scripts/bootstrap.sh            one-time host setup, starts Komodo
└── stacks/
    ├── .env.example                global variables (documentation)
    └── <stack>/
        ├── compose.yaml            the stack
        ├── .env.example            stack variables (documentation)
        ├── README.md               services, ports, variables of this stack
        └── config/<service>/...    configuration mounted into containers
```

`management` additionally holds `config/komodo/resources.toml`, the declaration of every other stack.

## Service checklist

Copy the shape of an existing service in the same stack. Every service should have:

| Item | Convention |
|------|-----------|
| `container_name` | the service name (`grafana`, `pelican-db`); Homepage and Alloy refer to it |
| `restart` | `unless-stopped` |
| `security_opt` | `no-new-privileges:true`, unless the image needs privileges (then document why) |
| Time zone | `TZ: ${TZ}` |
| Data | `${APPDATA}/<stack>/<service>:/<path>`; media/bulk `${STORAGE}/...` |
| Config from the repo | `./config/<service>/<file>:/<path>:ro` |
| Logging | stdout/stderr only; **no log files on the host**. Alloy ships it |
| Networks | its stack network; add `public-net` **only** if Traefik must reach it or another stack must |
| Ports | none, unless private: `${TAILSCALE_IP}:<port>:<container-port>` (range `10000–10050`) |
| Secrets | `${NAME}` from Variables; for must-have ones use `${NAME:?message}` so Compose refuses to start without them |
| Healthcheck | a **local** check (`curl localhost`), never one that depends on an external service: Traefik skips unhealthy containers |

### Exposing it publicly through Traefik

```yaml
networks: [<stack>-net, public-net]
labels:
  - "traefik.enable=true"
  - "traefik.http.routers.<name>.rule=Host(`<name>.${DOMAIN}`)"
  - "traefik.http.routers.<name>.entrypoints=web"
  - "traefik.http.services.<name>.loadbalancer.server.port=<container-port>"
```

Then add a Cloudflare tunnel public hostname `<name>.$DOMAIN` → `http://traefik:80`.

### Services that need host networking

Only when a service must see the LAN (device discovery): set `network_mode: host`, do not attach Docker networks, and route to it from Traefik with a file-provider route in `stacks/ingress/config/traefik/dynamic/<name>.yaml` that points to `http://host.docker.internal:<port>`. The rule can use `{{ env "DOMAIN" }}`. Home Assistant is the only such service today.

### Exposing it privately (tailnet only)

```yaml
ports:
  - "${TAILSCALE_IP}:10006:8080"     # next free port in 10000-10050
```

and keep the service off `public-net`.

## Adding a service to an existing stack

1. Add the service to `stacks/<stack>/compose.yaml` following the checklist.
2. Put its config under `stacks/<stack>/config/<service>/` and mount it read-only.
3. New variable? Add it to the stack's `.env.example`, to the stack's `environment` in `resources.toml` (`NAME=[[NAME]]`) and create the Komodo Variable.
4. Add it to Homepage (`stacks/monitoring/config/homepage/services.yaml`); secrets as `{{HOMEPAGE_VAR_*}}` plus the matching `HOMEPAGE_VAR_*` entry in the monitoring compose file and a Variable.
5. Update the stack README (services table, ports, variables) and, for a public hostname, the routes table in [architecture.md](architecture.md#routes).
6. Push, **Pull** the repo in Komodo, **Deploy** the stack.

## Adding a stack

1. Create `stacks/<name>/compose.yaml`, `.env.example`, `README.md` and `config/` as above. Name the Compose network `<name>-net` and join `public-net` (`external: true`) only where needed.
2. Add the stack to `stacks/management/config/komodo/resources.toml`:

   ```toml
   [[stack]]
   name = "<name>"
   description = "…"
   tags = ["apps"]
   deploy = true
   after = ["ingress"]

   [stack.config]
   server = "homelab"
   linked_repo = "infrastructure"
   run_directory = "stacks/<name>"
   file_paths = ["compose.yaml"]
   environment = """
   APPDATA=[[APPDATA]]
   STORAGE=[[STORAGE]]
   LOGGING=[[LOGGING]]
   BACKUPS=[[BACKUPS]]
   TZ=[[TZ]]
   DOMAIN=[[DOMAIN]]
   TAILSCALE_IP=[[TAILSCALE_IP]]
   """
   webhook_enabled = true
   poll_for_updates = true
   auto_update = true
   ```

   The project name equals the stack name, so Alloy labels its logs `stack="<name>"` automatically.
3. Create the data directories on the host with the right owner (`mkdir -p $APPDATA/<name>/…`, `chown` to the image's user).
4. Create any new Variables, push, Pull the sync, **review the diff**, Execute, then Deploy.
5. Add the stack to the table in the root [README](../README.md) and to [architecture.md](architecture.md).

## Naming

| Thing | Pattern | Example |
|-------|---------|---------|
| Stack / Compose project | lowercase, one word | `medialab` |
| Stack network | `<stack>-net` | `media-net` |
| Container | service name; prefix when ambiguous | `pelican-db` |
| Hostname | `<name>.$DOMAIN` | `analytics.$DOMAIN` |
| Homepage secrets | `HOMEPAGE_VAR_<SERVICE>_KEY` | `HOMEPAGE_VAR_RADARR_KEY` |
