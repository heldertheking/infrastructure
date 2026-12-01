# Stack: home-assistant

[Home Assistant](https://www.home-assistant.io) (Container install) for home automation, reachable at `https://home.$DOMAIN`.

## Services

| Service         | Image                                          | Purpose                               |
|-----------------|------------------------------------------------|---------------------------------------|
| `homeassistant` | `ghcr.io/home-assistant/home-assistant:stable` | Home automation core, UI on port 8123 |

### How it is wired

```mermaid
flowchart LR
    classDef edge fill:#fff3d6,stroke:#d19a1f,color:#3a2a00
    classDef app fill:#e3f6e8,stroke:#2f9e57,color:#0b3b1d
    classDef hw fill:#e8eefc,stroke:#4c6fd1,color:#102040

    user(["Browser / mobile app"]):::hw --> cf["Cloudflare Tunnel"]:::edge --> traefik["Traefik"]:::edge
    traefik -- "file route<br/>host.docker.internal:8123" --> ha["homeassistant<br/>network_mode: host"]:::app

    ha -- "mDNS / SSDP / DHCP" --> lan[("LAN devices<br/>Hue, Shelly, Cast, ...")]:::hw
    ha -- "D-Bus → BlueZ" --> bt["Bluetooth LE<br/>(built-in Intel AX211)"]:::hw
    ha -. "/dev/serial/by-id" .-> stick["Zigbee / Z-Wave stick<br/>(to be added)"]:::hw
```

## Why it is different from the other stacks

| Setting                                 | Reason                                                                                                                                                                                                                              |
|-----------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `network_mode: host`                    | device discovery (mDNS, SSDP, DHCP, Chromecast, HomeKit) does not work across Docker bridges, and macvlan is not possible because the host is on Wi-Fi. The container therefore has no Docker network and **no Traefik labels**.    |
| `http.trusted_proxies`                  | [`config/homeassistant/configuration.yaml`](config/homeassistant/configuration.yaml) trusts the Docker address range; without it every proxied request gets `400 Bad Request`.                                                      |
| `cap_add: NET_ADMIN, NET_RAW`           | network discovery and Bluetooth.                                                                                                                                                                                                    |
| `/run/dbus` mount                       | Bluetooth goes through the host's `bluetoothd` over D-Bus.                                                                                                                                                                          |
| `apparmor=unconfined`                   | the host's D-Bus daemon refuses messages from Docker's default AppArmor profile (`AccessDenied ... AppArmor policy prevents this sender`), which breaks Bluetooth. Only this container is unconfined; `no-new-privileges` stays on. |
| `configuration.yaml` read-only from git | the declarative part is versioned. UI-managed files (`automations.yaml`, `scenes.yaml`, `scripts.yaml`, `.storage/`) stay in `$APPDATA/home-assistant/config`.                                                                      |

## Prerequisites

- Variables `APPDATA`, `TZ` and the other global ones exist in Komodo. This stack has no variables of its own.
- The host's `bluetooth` service is running (`systemctl is-active bluetooth`).
- Cloudflare tunnel: add a public hostname `home.$DOMAIN` → `http://traefik:80`.
- `ingress` is redeployed once after this change, so Traefik gets `DOMAIN` and the host-gateway mapping.

## Setup

Deployed by Komodo (see [Komodo & GitOps](../../docs/komodo.md)). The stack's `environment` is declared in [`resources.toml`](../management/config/komodo/resources.toml).

First start: open `https://home.$DOMAIN` (or `http://<host-lan-ip>:8123`), create the owner account and enable multi-factor authentication under *Profile*, because this instance is public. Existing data from the earlier container in `$APPDATA/home-assistant/config` is reused.

## Adding a Zigbee or Z-Wave stick

Home Assistant talks to the radio through a serial device that must be passed into the container.

1. Plug in the stick, preferably on a **short USB extension cable** (USB 3 ports and the PC case disturb 2.4 GHz).
2. Find the stable path:

   ```bash
   ls -l /dev/serial/by-id/
   ```

3. Add it to the service in [`compose.yaml`](compose.yaml) and push:

   ```yaml
       devices:
         - /dev/serial/by-id/usb-<your-stick>:/dev/ttyZigbee
   ```

4. Pull the repo in Komodo and redeploy the stack.
5. In Home Assistant: *Settings → Devices & services → Add integration*
   - **Zigbee:** *Zigbee Home Automation (ZHA)* and select `/dev/ttyZigbee`. Nothing else to install.
   - **Z-Wave:** run a separate `zwave-js-ui` container (add it to this stack) and connect the *Z-Wave* integration to it.
6. Do not move the stick between ports or hosts after pairing devices; always use the `/dev/serial/by-id` path.

Pairing devices and the radio network key live in `$APPDATA/home-assistant/config/.storage`, so that directory must be part of your backups.

## Bluetooth

Works with the host's built-in Intel adapter (BLE sensors and thermometers). Range is limited; a USB Bluetooth adapter or an ESPHome Bluetooth proxy extends it.

## Exposed ports

| Port   | Binding                               | Purpose                                                                                                               |
|--------|---------------------------------------|-----------------------------------------------------------------------------------------------------------------------|
| `8123` | all host interfaces (host networking) | Home Assistant UI. Public access goes through Traefik; the LAN can also reach it directly, which the mobile app uses. |

Host networking also opens the discovery ports Home Assistant needs (mDNS `5353`, SSDP `1900`, and the ports of enabled integrations) on the LAN interface.
