# Documentation

Everything about how this homelab is built, deployed and operated. Start at the [repository README](../README.md) for the overview; use this folder for the details.

| Document | Read it when you want to… |
|----------|---------------------------|
| [Architecture](architecture.md) | understand how traffic, networks, logs, metrics and deployments flow (diagrams) |
| [Komodo & GitOps](komodo.md) | bootstrap the host, understand the sync, change or deploy something, recover from a broken state |
| [Configuration](configuration.md) | look up an environment variable, a Komodo Variable, a path or a port |
| [Security](security.md) | know what is exposed, what is hardened and what to do about it |
| [Stack & service conventions](stack-and-service-definition.md) | add a new service or a whole new stack the same way as the others |
| [Troubleshooting](troubleshooting.md) | fix something that is broken (every entry is a real incident from this setup) |

Per-stack details (services, ports, variables) live next to the code:
[`ingress`](../stacks/ingress/README.md) ·
[`management`](../stacks/management/README.md) ·
[`monitoring`](../stacks/monitoring/README.md) ·
[`medialab`](../stacks/medialab/README.md) ·
[`automation`](../stacks/automation/README.md) ·
[`pelican`](../stacks/pelican/README.md) ·
[`home-assistant`](../stacks/home-assistant/README.md)

## How the diagrams are made

Diagrams are [Mermaid](https://mermaid.js.org/) code blocks. GitHub, GitLab, VS Code (Markdown preview) and Obsidian render them; there is nothing to export or keep in sync. Edit the text, the picture follows.
