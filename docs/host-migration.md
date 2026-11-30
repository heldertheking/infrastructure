# Host migration runbook

`/opt/appdata` → `/srv/appdata`, HDD mountpoint `/mnt/storage-hdd` → `/mnt/storage`, and the old logging layout → the new monitoring layout. Run as root, in order. Nothing is deleted; the old paths stay as symlinks until you remove them.

## 0. Look before you touch

```bash
ls /opt/appdata                      # expect: base ingress logging monitoring medialab automation pelican
findmnt /mnt/storage-hdd             # note the SOURCE (device/UUID)
grep -n storage-hdd /etc/fstab
docker ps --format '{{.Names}}\t{{.Label "com.docker.compose.project"}}'
grep -rIls -e /opt/appdata -e /mnt/storage-hdd /etc /usr/local /var/spool/cron   # hard-coded references to fix later
docker ps -q | xargs docker inspect --format '{{.Name}} {{range .Mounts}}{{.Source}} {{end}}' | grep -e /opt/appdata -e /mnt/storage-hdd
```

The last two list things that still point at the old paths (`/etc/pelican/config.yml`, cron jobs, Glances, frp, …).

## 1. Stop the old stacks

In Portainer, stop (don't delete) the stacks, or from the shell:

```bash
for p in ingress base monitoring logging medialab automation pelican; do
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$p")
  [ -n "$ids" ] && docker update --restart=no $ids && docker stop -t 90 $ids
done
docker ps    # only unrelated containers (game servers, glances, …) should remain
```

## 2. Back up app data

```bash
tar --numeric-owner -C /opt -czpf /mnt/storage-hdd/backups/appdata-pre-migration.tgz appdata
tar -tzf /mnt/storage-hdd/backups/appdata-pre-migration.tgz > /dev/null && echo backup ok
```

## 3. Move app data (same SSD, so this is an instant rename)

```bash
mv /opt/appdata /srv/appdata
ln -s /srv/appdata /opt/appdata      # rollback aid, remove at the end
```

## 4. Re-organise into the new layout

```bash
cd /srv/appdata
mkdir -p monitoring _archive

# logging → monitoring
mv logging/loki/data   monitoring/loki
mv logging/alloy/data  monitoring/alloy
mv logging/grafana     monitoring/grafana

# archive what the new setup no longer uses (config now lives in the repo)
mv logging              _archive/logging
mv base                 _archive/base
mv monitoring/beszel    _archive/beszel
mv monitoring/homelable _archive/homelable
mv monitoring/homepage  _archive/homepage
mv ingress/traefik      _archive/traefik
# medialab/scripts: copy into stacks/medialab/config/sabnzbd/scripts in the repo, then archive it

# new service + ownership
mkdir -p monitoring/prometheus
chown 65534:65534 monitoring/prometheus
chown -R 10001:10001 monitoring/loki
chown -R 472:472 monitoring/grafana
```

Stays as it is: `automation/{n8n,ollama}`, `medialab/*`, `pelican/{panel,db,redis}`, `monitoring/uptime-kuma`.

## 5. Rename the HDD mountpoint

```bash
cp -a /etc/fstab /etc/fstab.bak
umount /mnt/storage-hdd              # "busy"? → fuser -vm /mnt/storage-hdd
mkdir -p /mnt/storage
sed -i 's#/mnt/storage-hdd#/mnt/storage#' /etc/fstab
systemctl daemon-reload
mount /mnt/storage
findmnt /mnt/storage && ls /mnt/storage    # expect media, medialab, backups, …
rmdir /mnt/storage-hdd && ln -s /mnt/storage /mnt/storage-hdd    # rollback aid
```

If `mount` fails: `cp /etc/fstab.bak /etc/fstab && mount /mnt/storage-hdd`.

## 6. Fix hard-coded references

Whatever step 0 listed: change `/mnt/storage-hdd` → `/mnt/storage` and `/opt/appdata` → `/srv/appdata` (Pelican `config.yml`, cron, Glances, frp, …).

## 7. Bring everything back

```bash
APPDATA=/srv/appdata STORAGE=/mnt/storage BACKUPS=/mnt/storage/backups DOMAIN=example.com ./scripts/bootstrap.sh
```

Then the Komodo sync and per-stack environment (see `stacks/management/README.md`). Before Komodo deploys, remove the old stopped containers (they reuse the same container names; data is in bind mounts, so this is safe):

```bash
docker rm $(docker ps -aq --filter status=exited --filter "label=com.docker.compose.project")
```

Delete the old Portainer stacks in its UI afterwards.

## 8. Clean up (only when everything runs)

```bash
rm /opt/appdata /mnt/storage-hdd     # the two compat symlinks
# keep /srv/appdata/_archive and the backup tarball until you are sure
```

## Rollback (before step 7)

```bash
rm /opt/appdata && mv /srv/appdata /opt/appdata
umount /mnt/storage; rm /mnt/storage-hdd; mkdir -p /mnt/storage-hdd
cp /etc/fstab.bak /etc/fstab && systemctl daemon-reload && mount /mnt/storage-hdd
# then start the stopped containers again from Portainer
```
