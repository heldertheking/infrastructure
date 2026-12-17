# Stack: productivity

Task tracking (Kaneo) and AI agent orchestration (Claude Code, Antigravity).

| Service | URL | Purpose |
|---------|-----|---------|
| `kaneo` | `https://tasks.$DOMAIN` | Tickets/projects, GitHub sync, per-project webhooks |
| `productivity-db` | internal | Postgres 16, database for Kaneo (created by `init-dbs.sh` on first start) |
| `ai-orchestration` | internal (`http://ai-orchestration:8080/webhook`) | Receives Kaneo webhooks, runs `claude` / `agy` in a one-shot sandbox container |
| `docker-proxy-agents` | internal | Docker socket proxy: container create/start/wait/logs/kill/delete only |
| `ai-sandbox` | none | Build-only; produces the sandbox image (exits immediately) |

Data lives in `$APPDATA/productivity/`. `init-dbs.sh` only runs when `postgres/` is empty.

## Variables

Every stack-specific variable is named `PRODUCTIVITY_<SERVICE>_<VARIABLE>` and the Komodo Variable has the same name as the env var. Global variables (`APPDATA`, `TZ`, `DOMAIN`, ...) are shared by all stacks.

| Variable | What it is | How to get it |
|----------|-----------|---------------|
| `PRODUCTIVITY_DB_ROOT_PASSWORD` | Postgres superuser password | `openssl rand -hex 24` |
| `PRODUCTIVITY_DB_KANEO_PASSWORD` | `kaneo` DB role password | `openssl rand -hex 24` |
| `PRODUCTIVITY_KANEO_AUTH_SECRET` | Kaneo session signing key | `openssl rand -hex 32` |
| `PRODUCTIVITY_KANEO_NOTIFICATION_SECRET` | Encrypts stored webhook secrets; never change it afterwards | `openssl rand -hex 32` |
| `PRODUCTIVITY_KANEO_GITHUB_OAUTH_CLIENT_ID` | GitHub OAuth App client ID | GitHub OAuth App |
| `PRODUCTIVITY_KANEO_GITHUB_OAUTH_CLIENT_SECRET` | GitHub OAuth App client secret | GitHub OAuth App |
| `PRODUCTIVITY_KANEO_GITHUB_APP_ID` | GitHub App ID | GitHub App |
| `PRODUCTIVITY_KANEO_GITHUB_APP_NAME` | GitHub App slug | GitHub App |
| `PRODUCTIVITY_KANEO_GITHUB_WEBHOOK_SECRET` | GitHub App webhook secret | `openssl rand -hex 32`, same value in the App |
| `PRODUCTIVITY_KANEO_GITHUB_PRIVATE_KEY_BASE64` | GitHub App private key, base64 on one line | `base64 -w0 key.pem` |

## GitHub

- **OAuth App** (github.com/settings/developers): homepage `https://tasks.$DOMAIN`, callback `https://tasks.$DOMAIN/api/auth/callback/github`.
- **GitHub App** (github.com/settings/apps): homepage `https://tasks.$DOMAIN`, webhook URL `https://tasks.$DOMAIN/api/github-integration/webhook`, repository permissions Issues (read/write), Pull requests (read), Contents (read), Metadata (read); events Issues, Issue comment, Pull request, Push. Generate a private key, install the App on the repo.

## First run

1. Deploy. Open `tasks.$DOMAIN` and create the first account (becomes instance admin); registration is disabled for everyone after that.

## AI agents (`ai-orchestration/`)

A small zero-dependency Node server. Kaneo sends project webhooks to it; it starts a throwaway container per job, which clones the repo, runs the CLI headless, pushes branch `ai/<agent>-<ticket#>`, and the result is posted back as a ticket comment.

**Triggers** (Kaneo has no mention or "assigned" webhook event, so):
- `task.comment_created` containing `@claude` or `@antigravity` runs that agent with the comment as the request.
- `task.status_changed` from Review to Ready on a ticket assigned to an agent (done by a person) runs a rework: the agent resumes its existing branch and fixes the review feedback found on its pull request.
- `task.assignee_changed` to one of the two agent users runs that agent on the ticket.

Agents post as their own Kaneo users, with no extra tag. Comments authored by either agent user are ignored, so agents cannot re-trigger themselves or each other.

### Configuration

Four Komodo Variables (secrets only):

| Variable | What it is |
|----------|-----------|
| `PRODUCTIVITY_AGENTS_WEBHOOK_SECRET` | `openssl rand -hex 32`; same value as the Kaneo webhook secret (HMAC `X-Kaneo-Signature`) |
| `PRODUCTIVITY_AGENTS_KANEO_API_KEY_CLAUDE` | API key of the `claude` Kaneo user (Settings > Account > API Keys while logged in as that user) |
| `PRODUCTIVITY_AGENTS_KANEO_API_KEY_ANTIGRAVITY` | Same for the `antigravity` user |
| `PRODUCTIVITY_AGENTS_GITHUB_TOKEN` | Fine-grained PAT, Contents read/write on the target repos only |

Everything else is in [`ai-orchestration/config.json`](ai-orchestration/config.json) (baked into the image, edit and push to change):

- `repoOwner`: every Kaneo project the agent users can access works with no setup; project `foo` maps to `https://github.com/<repoOwner>/foo.git` on its default branch. A mismatch gets a comment on the ticket.
- `projects`: optional overrides, Kaneo project name (or id) to `{ repo, branch }`.
- Agent user ids are read from each key's `/user/me` at startup, so assignment needs no config.
- `alert`: `projectName` for re-login tickets, `assigneeId` (your Kaneo user id), `status` column slug.

The Kaneo API URL is derived from `DOMAIN`. Auth is the saved CLI login only (below).

### Login instead of API keys

Both CLIs can use a saved login on the host. The server bind-mounts `$APPDATA/productivity/agents/claude` at `~/.claude` and `$APPDATA/productivity/agents/antigravity` at `~/.gemini/antigravity-cli` (read-write so token refreshes persist) in the sandbox. Log in once on the server, using the sandbox image so versions match:

```sh
sudo mkdir -p $APPDATA/productivity/agents/{claude,antigravity} && sudo chown -R 1000:1000 $APPDATA/productivity/agents
docker run -it --rm --entrypoint claude -v $APPDATA/productivity/agents/claude:/home/agent/.claude ai-sandbox:latest      # then /login
docker run -it --rm --entrypoint agy -v $APPDATA/productivity/agents/antigravity:/home/agent/.gemini/antigravity-cli ai-sandbox:latest
```

Notes: parallel sandboxes of one agent share one refresh token, so keep `MAX_CONCURRENT` low if you see auth errors. A sandboxed agent can read its own login, which is the cost of this approach.

### Board flow

Board: Inbox, Ready, In Progress, Review, Test, Done (column slugs in `statuses` in `config.json`).

1. Assigned to an agent: the ticket moves to **In Progress** first, then the agent runs.
2. On success the agent's branch (`ai/<agent>-<ticket#>`) is pushed, a pull request is opened if none exists (`createPullRequests`), the answer and PR link are posted, and the ticket moves to **Review**. After that only a person moves it on (Test, Done).
3. A person moves Review back to **Ready**: the agent starts again on the same branch, reads the PR's review comments and fixes those points, then returns the ticket to Review.
4. If a run fails or times out, the ticket goes back to the column it was in and the comment says why.

Comment mentions (`@agent`) never move the ticket.

The GitHub token also needs **Pull requests: read and write** for this. Add `task.status_changed` to the Kaneo webhook events.

### Re-login tickets

When a sandbox run fails and its output looks like an expired or missing login (pattern `AUTH_ERR_RE` in `server.js`), the server creates a high-priority ticket "Re-login required: <agent>" assigned to `alert.assigneeId` with the fix command, and comments on the original ticket. Before creating, it looks in the alert project (`alert.projectName`) for a ticket with the same title assigned to you that is not in a done/closed/archived/cancelled column, and skips creation if one exists, so restarts and repeat failures don't duplicate it. A short in-memory flag avoids re-querying on every failure and resets after that agent's next successful run. If the lookup fails it creates the ticket anyway.

Detection is reactive: the CLIs refresh tokens themselves, so the real expiry only shows when a run fails. It is not a warning ahead of time, and an error message that the pattern misses will show up as an ordinary failed run.

### Setup

1. In Kaneo: project settings > Integrations > Generic webhook, URL `http://ai-orchestration:8080/webhook`, the secret above, events `task.created`, `task.comment_created`, `task.assignee_changed` and `task.status_changed`.
2. Add `DEBUG: "1"` to the service environment once and check the logs: Kaneo documents no field name for the new assignee in `task.assignee_changed`, so `route()` in `server.js` guesses several (`data.assigneeId`, `newAssigneeId`, ...). Adjust to what you see.

### Limits

- `maxRunsPerHour` in `config.json` (default 10) caps accepted runs across all agents; extra mentions get a "mention me again later" comment.
- Each sandbox has a hard `timeout` inside the container, a little shorter than the orchestrator's `SANDBOX_TIMEOUT_MIN` kill, so a sandbox cannot outlive its orchestrator. Leftover sandboxes (label `ai-orchestration=sandbox`) are deleted at startup.

### Isolation

- Docker access is only via `docker-proxy-agents` (images, exec, networks, volumes, build, swarm all off). The proxy cannot filter request bodies, so the orchestrator itself hardcodes the sandbox config (no privileged, no binds, all caps dropped, read-only rootfs, tmpfs workdir, memory/CPU/PID limits, timeout, `no-new-privileges`). Treat the orchestrator as trusted code.
- Sandboxes join `agent-sandbox-net` (not `productivity-net`) and get only the chosen agent's credentials. They do have outbound internet and can reach the LAN; add firewall rules on the host if that matters.
- Agents run with permissions prompts disabled; the container is the boundary. Only give the GitHub token repos you are fine with an agent pushing branches to.

### Unverified

The `agy` flags (`-p`, `--dangerously-skip-permissions`), install script and `GEMINI_API_KEY`/`modelProvider` setup come from third-party blog posts, not Google docs. The sandbox build fails loudly if `agy` is not found.
