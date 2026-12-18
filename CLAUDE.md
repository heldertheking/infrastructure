# Repository conventions

Read `docs/stack-and-service-definition.md` before adding or changing a stack or service.

- **No YAML anchors/aliases/merge keys** (`&x`, `*x`, `<<:`) in compose files. Repeat the values per service, even when verbose.
- **Storage:** app state in `${APPDATA}/<stack>/...`, bulk data (media, mail, backups) in `${STORAGE}/<stack>/...`. Never hardcode host paths such as `/mnt/storage-hdd`.
- **Variables:** stack-specific Komodo Variables are named `<STACK>_<SERVICE>_<VARIABLE>` (e.g. `PRODUCTIVITY_DB_KANEO_PASSWORD`). Add each one to the stack's `.env.example`, to its `environment` block in `stacks/management/config/komodo/resources.toml`, and to `docs/configuration.md`.
- **Public services** use one `<name>.${DOMAIN}` Traefik route on the `web` entrypoint (TLS ends at Cloudflare); do not add TLS/`websecure` labels.
- Keep docs in step with changes: stack README, root README table, `docs/architecture.md` routes.
