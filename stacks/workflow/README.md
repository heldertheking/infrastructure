# Stack: automation

Workflow automation and local AI inference.

## Services

| Service | Image | Purpose |
|---------|-------|---------|
| `n8n` | `n8nio/n8n:latest` | Visual workflow automation platform with 400+ integrations |
| `ollama` | `ollama/ollama:latest` | Local LLM inference server (run models without cloud APIs) |
| `docker-proxy-automation` | `tecnativa/docker-socket-proxy` | Read-only Docker API proxy so n8n can inspect containers safely |

### Interactions

```mermaid
flowchart LR
    N8N["n8n"] -->|public-net| Traefik["Traefik<br/>automation.$DOMAIN"]
    N8N -->|"automation-net<br/>tcp://docker-proxy-automation:2375"| DockerProxy["docker-proxy-automation"]
    DockerProxy --> DockerInfo[("Docker container/<br/>network info")]
    N8N -->|"automation-net<br/>http://ollama:11434"| Ollama["ollama"]
```

n8n and Ollama log to stdout/stderr only; Alloy (monitoring stack) ships them to Loki. Ollama model data is persisted in `$APPDATA/automation/ollama`.

## Prerequisites

- `public-net` exists (created by `scripts/bootstrap.sh`)
- Sufficient RAM: n8n is capped at 1.5 GB, Ollama at 3.5 GB — ensure at least 6 GB free
- If running GPU-accelerated Ollama, add the appropriate `deploy.resources.reservations.devices` block

## Setup

Deployed by Komodo (see [Komodo & GitOps](../../docs/komodo.md)). The stack's `environment` is declared in [`resources.toml`](../management/config/komodo/resources.toml) as `NAME=[[NAME]]` lines; the values are Komodo Variables (list: [configuration](../../docs/configuration.md#komodo-variables)). Never edit the Environment field in the Komodo UI.

Without Komodo, from the repo checkout:

```bash
cp stacks/.env.example stacks/.env && cp stacks/automation/.env.example stacks/automation/.env   # edit both
docker compose -f stacks/automation/compose.yaml --env-file stacks/.env --env-file stacks/automation/.env up -d
```

## Configuration Variables

Uses the global variables from [`../.env.example`](../.env.example). Stack-specific variables are in [`.env.example`](.env.example):

| Variable | Description | Example |
|----------|-------------|---------|
| *(none)* | This stack needs no variables beyond the global set | |
