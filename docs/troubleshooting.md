# Troubleshooting

Every entry below happened while building this setup. Find the symptom, check the cause.

```mermaid
flowchart TD
    start(["Something is wrong"]) --> q1{"Container running?"}
    q1 -- "no / restarting" --> logs["docker logs &lt;name&gt;<br/>or Komodo → stack → service → logs"]
    q1 -- yes --> q2{"Healthy?"}
    q2 -- "unhealthy / starting" --> hc["Healthcheck failing →<br/>Traefik hides it (404)"]
    q2 -- yes --> q3{"404 from Traefik?"}
    q3 -- yes --> labels["Check Host rule, public-net,<br/>and the health status"]
    q3 -- no --> q4{"Deploy failed?"}
    q4 -- yes --> vars["Compose error →<br/>check Variables for typos"]
    q4 -- no --> graf["Look in Grafana → Logs<br/>(filter by stack / service)"]
```

## Deploys

### `undefined volume [[APPDATA]]/...` / `[[NAME]]` shows up in a container

A Komodo Variable the stack references does not exist (or is misspelled). Komodo does **not** fail on this: the literal `[[NAME]]` is written to `.env`. Create/rename the Variable, then **Deploy** again. Find leftovers:

```bash
for c in $(docker ps -q); do docker inspect $c --format '{{.Name}} {{range .Config.Env}}{{println .}}{{end}}' | grep -F '[[' | cut -d= -f1; done
```

### Containers mount `/medialab/...`, n8n/Seerr crash with `EACCES`, ports open on `0.0.0.0`

The stack was deployed while `APPDATA`/`TAILSCALE_IP` were empty. Docker created root-owned empty directories at `/`. Stop the stack, create the Variables, redeploy, then `rm -r /medialab /automation` (they only contain empty folders: check with `ls -R` first). Your real data in `/srv/appdata` is untouched.

### The sync wants to erase every stack's environment

An omitted `environment` is treated as empty. Do **not** execute. Make sure each `[[stack]]` in `resources.toml` has its `environment` block with `[[NAME]]` lines.

### Variables declared in the TOML are ignored

The sync only creates Variables when `include_variables` is enabled on the sync. Create Variables in the UI instead (as documented).

### A pending diff keeps reappearing after Execute

Someone edited a stack in the UI. The file wins: edit `resources.toml` and Execute.

## Routing

### A service returns 404 from Traefik

1. `docker ps` — status must say `(healthy)` or have no healthcheck. **Traefik silently skips `starting`/`unhealthy` containers.** Seen with Uptime Kuma: its healthcheck pinged healthchecks.io with a placeholder UUID, got HTTP 400 and the container never became healthy. Healthchecks must be local.
2. The container must be on `public-net` and have `traefik.enable=true`.
3. The `Host(...)` rule must match the URL; `$DOMAIN` must be set.
4. Look at the Traefik dashboard (`http://<tailscale-ip>:81`).

### Services in the Cloudflare log: `Incoming request ended abruptly: context canceled`

Harmless: the browser cancelled a request (page navigation, widget refresh).

## Home Assistant

### `400 Bad Request` at `home.$DOMAIN`

`http.trusted_proxies` in `config/homeassistant/configuration.yaml` must contain the address range of the Docker networks (`172.16.0.0/12`). Restart the container after changing it.

### `502 Bad Gateway` / `404` at `home.$DOMAIN`

1. `docker ps`: `homeassistant` must be up (the first start takes up to two minutes).
2. `ingress` must have been redeployed after the stack was added, so Traefik has `DOMAIN` and `host.docker.internal`.
3. The Cloudflare tunnel needs a public hostname `home.$DOMAIN` → `http://traefik:80`.
4. From a container: `docker run --rm --network public-net --add-host host.docker.internal:host-gateway curlimages/curl -sI http://host.docker.internal:8123` must answer. A host firewall (ufw) may need `ufw allow from 172.16.0.0/12 to any port 8123 proto tcp`.

### Bluetooth: `AccessDenied ... AppArmor policy prevents this sender`

The host's D-Bus daemon refuses Docker's default AppArmor profile. The container runs with `apparmor=unconfined` and `/run/dbus` mounted; check both are still in `compose.yaml`, and that `systemctl is-active bluetooth` is `active` on the host.

### Devices are not discovered

Discovery needs host networking and a working multicast path. The host is on Wi-Fi, which is the weakest link: connect the Ethernet port if you can.

## Monitoring

### Grafana Logs dashboard: `queries require at least one regexp or equality matcher that does not have an empty-compatible value`

Loki rejects `{stack=~".*"}` selectors. Dashboard variables use `.+` as their "All" value; keep it that way when adding variables.

### "Host" log lines appear although one service is selected

The bottom panel *Host log files* is intentionally independent of the Stack/Service filters. The other panels select by `stack`/`service` labels only.

### Loki restarts with `field final_sleep not found in type ingester.Config`

`final_sleep` belongs under `ingester.lifecycler`. Validate any Loki change before pushing:

```bash
docker run --rm -v ./loki.yaml:/etc/loki/loki.yaml:ro grafana/loki:3 -config.file=/etc/loki/loki.yaml -verify-config
```

### Alloy logs an error every 10 s about a missing file

A dangling symlink or unreadable file matched the host log glob (e.g. `/var/log/installer/`). Exclude it with `__path_exclude__` in `config/alloy/alloy.alloy`.

### I changed a config file and nothing happened

Compose recreates a container when the *Compose definition* changes, not when a bind-mounted file changes. After **Pull**, restart the container (`docker restart alloy`, or Komodo → stack → service → Restart). Grafana dashboards and provisioning are re-read by Grafana itself.

## Data and permissions

### A service cannot write to its data directory

Check the owner against what the image runs as:

| Directory | Owner |
|-----------|-------|
| `$APPDATA/monitoring/prometheus` | `65534:65534` |
| `$APPDATA/monitoring/loki` | `10001:10001` |
| `$APPDATA/monitoring/grafana` | `472:472` |
| `$APPDATA/medialab/*` | `911:911` (LinuxServer default; `PUID`/`PGID`) |

`bootstrap.sh` sets the monitoring ones.

### Pelican database does not accept the password

`PELICAN_DB_*` are only used by MariaDB when it **initialises an empty data directory**. On an existing database the stored passwords win. Use the existing values in the Variables; to change them, change them in MariaDB first.

## Komodo

### Container name conflict on first deploy

`The container name "/grafana" is already in use`: an old container from a previous setup still exists. Remove the stopped one (`docker rm <name>`); data lives in bind mounts and is unaffected.

### Periphery is not connected

`docker logs management-periphery-1` and `management-core-1`. The server name in Komodo must equal `PERIPHERY_CONNECT_AS` (`homelab`).

### `fatal: detected dubious ownership` running git in the checkout by hand

The checkout is owned by root. Add `-c safe.directory=/etc/komodo/repos/infrastructure` to your git command.
