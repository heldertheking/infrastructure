# Stack: productivity

Task tracking and a wiki.

| Service | URL | Purpose |
|---------|-----|---------|
| `kaneo` | `https://tasks.$DOMAIN` | Tickets/projects, GitHub sync, per-project webhooks |
| `docmost` | `https://wiki.$DOMAIN` | Wiki |
| `productivity-db` | internal | Postgres 16, one database per app (created by `init-dbs.sh` on first start) |
| `docmost-redis` | internal | Docmost cache/queue |

Data lives in `$APPDATA/productivity/`. `init-dbs.sh` only runs when `postgres/` is empty.

## Variables

Every stack-specific variable is named `PRODUCTIVITY_<SERVICE>_<VARIABLE>` and the Komodo Variable has the same name as the env var. Global variables (`APPDATA`, `TZ`, `DOMAIN`, ...) are shared by all stacks.

| Variable | What it is | How to get it |
|----------|-----------|---------------|
| `PRODUCTIVITY_DB_ROOT_PASSWORD` | Postgres superuser password | `openssl rand -hex 24` |
| `PRODUCTIVITY_DB_KANEO_PASSWORD` | `kaneo` DB role password | `openssl rand -hex 24` |
| `PRODUCTIVITY_DB_DOCMOST_PASSWORD` | `docmost` DB role password | `openssl rand -hex 24` |
| `PRODUCTIVITY_KANEO_AUTH_SECRET` | Kaneo session signing key | `openssl rand -hex 32` |
| `PRODUCTIVITY_KANEO_NOTIFICATION_SECRET` | Encrypts stored webhook secrets; never change it afterwards | `openssl rand -hex 32` |
| `PRODUCTIVITY_KANEO_GITHUB_OAUTH_CLIENT_ID` | GitHub OAuth App client ID | GitHub OAuth App |
| `PRODUCTIVITY_KANEO_GITHUB_OAUTH_CLIENT_SECRET` | GitHub OAuth App client secret | GitHub OAuth App |
| `PRODUCTIVITY_KANEO_GITHUB_APP_ID` | GitHub App ID | GitHub App |
| `PRODUCTIVITY_KANEO_GITHUB_APP_NAME` | GitHub App slug | GitHub App |
| `PRODUCTIVITY_KANEO_GITHUB_WEBHOOK_SECRET` | GitHub App webhook secret | `openssl rand -hex 32`, same value in the App |
| `PRODUCTIVITY_KANEO_GITHUB_PRIVATE_KEY_BASE64` | GitHub App private key, base64 on one line | `base64 -w0 key.pem` |
| `PRODUCTIVITY_DOCMOST_APP_SECRET` | Docmost signing key (min 32 chars) | `openssl rand -hex 32` |

## GitHub

- **OAuth App** (github.com/settings/developers): homepage `https://tasks.$DOMAIN`, callback `https://tasks.$DOMAIN/api/auth/callback/github`.
- **GitHub App** (github.com/settings/apps): homepage `https://tasks.$DOMAIN`, webhook URL `https://tasks.$DOMAIN/api/github-integration/webhook`, repository permissions Issues (read/write), Pull requests (read), Contents (read), Metadata (read); events Issues, Issue comment, Pull request, Push. Generate a private key, install the App on the repo.

## First run

1. Deploy. Open `tasks.$DOMAIN` and create the first account (becomes instance admin); registration is disabled for everyone after that.
2. Open `wiki.$DOMAIN` and create the workspace and first account.
