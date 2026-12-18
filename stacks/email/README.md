# Stack: email

Self-hosted mail ([Mailu](https://mailu.io)) for `$DOMAIN`. **Inbound** mail reaches the homelab from the Oracle VPS through frp; **outbound** mail is relayed through Brevo (free tier, 300/day). A small exporter publishes the Brevo quota to Prometheus.

| Service | URL / port | Purpose |
|---------|-----------|---------|
| `front` (`email-front`) | `https://mail.$DOMAIN` (Traefik); `127.0.0.1:25/465/587/993` (frp) | Mailu nginx: web UI + mail TLS/proxy |
| `admin` | `/admin` on the web host | Accounts, domains, DKIM, quotas |
| `webmail` | `/webmail` on the web host | SnappyMail |
| `smtp` / `imap` / `antispam` | internal | Postfix, Dovecot, Rspamd |
| `resolver` | `192.168.203.254` | Unbound (DNSBL lookups need an own resolver) |
| `redis` | internal | Rspamd/admin state |
| `email-certs` | internal | certbot (Cloudflare DNS-01) writes `cert.pem`/`key.pem` for mail TLS, renews every 12 h check |
| `brevo-exporter` | `brevo-exporter:9720` (public-net, scraped by Alloy) | Daily quota, sent/delivered/bounced today |

Data: mail store in `$STORAGE/email/mail`; everything else in `$APPDATA/email/`.

## Hostnames

| Name | Record | Why |
|------|--------|-----|
| `mail.$DOMAIN` | `A` → Oracle VPS, **DNS only**; `MX` target | SMTP/IMAP; cert is issued for this name |
| `webmail.$DOMAIN` | Cloudflare tunnel public hostname → `http://traefik:80` | Web UI. Must differ from `mail.` because `mail.` points at the VPS, not the tunnel |

## Variables (Komodo Variables)

| Variable | What | Where |
|----------|------|-------|
| `EMAIL_MAILU_SECRET_KEY` | Mailu secret | `openssl rand -hex 16` |
| `EMAIL_BREVO_SMTP_LOGIN` / `EMAIL_BREVO_SMTP_KEY` | Relay credentials | Brevo → SMTP & API → SMTP |
| `EMAIL_BREVO_API_KEY` | For the exporter (read-only use) | Brevo → SMTP & API → API keys |
| `EMAIL_CERTS_CLOUDFLARE_TOKEN` | Token with Zone → DNS → Edit on the zone | Cloudflare → My Profile → API Tokens |
| `EMAIL_CERTS_ACME_EMAIL` | Let's Encrypt contact | |
| `EMAIL_BREVO_DAILY_LIMIT` (optional) | Default `300` | `.env` / compose default |

## frp

Mailu must see the real sender IP (SPF, rate limiting), so every frpc proxy sends PROXY protocol v2 and Mailu accepts it on the four mail ports (`PROXY_PROTOCOL`, trusted source `REAL_IP_FROM` = the Docker network). The ports are published on loopback only; connecting to them without a PROXY header fails by design.

```toml
[[proxies]]
name = "mailu-smtp"
type = "tcp"
localIP = "127.0.0.1"
localPort = 25
remotePort = 25
transport.proxyProtocolVersion = "v2"
# repeat for 465 (mailu-smtps), 587 (mailu-submission), 993 (mailu-imaps)
```

## Monitoring

- Grafana → **Email**: quota gauge (sent today / limit / remaining), Brevo delivered/bounced, plus Postfix relay/delivery/reject rates and problem logs from Loki.
- Grafana alert rules (`stacks/monitoring/config/grafana/provisioning/alerting/email.yaml`): daily limit above 80%, and exporter not reporting for 15 min. Notifications go to Grafana's default contact point, so set one under Alerting → Contact points.
- `brevo_*` metrics are scraped every 2 min by Alloy. "Today" is computed in `$TZ`; Brevo resets at midnight CET.
- `brevo_plan_credits` is the raw value of Brevo's `/account` call; `brevo_daily_limit` comes from `EMAIL_BREVO_DAILY_LIMIT`.

## Gotchas

- **Brevo authorised IPs**: Brevo blocks SMTP from unknown IPs by default. Add your home public IP (or deactivate blocking) under Security → Authorised IPs, or relaying fails with an auth/IP error.
- Residential/ISP: outbound 587 to Brevo must be open; inbound needs nothing (frp).
- Port 25 on the VPS must be open in the OCI security list **and** the VPS firewall; some Oracle accounts block outbound 25 only, inbound is fine.
- Mail clients use `smtp.$DOMAIN` (IMAP 993, SMTP 465/587) through the VPS.
- Backups: `$APPDATA/email/{data,dkim}` and `$STORAGE/email/mail`.
