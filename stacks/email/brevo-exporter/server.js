// Minimal Prometheus exporter for the Brevo transactional API. No dependencies (Node >= 18).
// Brevo's free plan resets its daily send limit at midnight CET, so "today" is computed in TZ.
const http = require('http');

const API = 'https://api.brevo.com/v3';
const KEY = process.env.BREVO_API_KEY;
const LIMIT = Number(process.env.BREVO_DAILY_LIMIT || 300);
const TZ = process.env.TZ || 'Europe/Zurich';
const CACHE_MS = 60_000;

let cache = { at: 0, body: '' };

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: TZ }); // YYYY-MM-DD

async function get(path) {
  const res = await fetch(API + path, {
    headers: { 'api-key': KEY, accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

async function collect() {
  const lines = [];
  const metric = (name, help, value, labels = {}, type = 'gauge') => {
    if (!lines.some((l) => l.startsWith(`# HELP ${name} `))) {
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    }
    const l = Object.entries(labels).map(([k, v]) => `${k}="${esc(v)}"`).join(',');
    lines.push(`${name}${l ? `{${l}}` : ''} ${Number(value) || 0}`);
  };

  let ok = 1;
  try {
    const d = today();
    const [report, account] = await Promise.all([
      get(`/smtp/statistics/aggregatedReport?startDate=${d}&endDate=${d}`),
      get('/account'),
    ]);
    metric('brevo_daily_limit', 'Configured daily send limit', LIMIT);
    metric('brevo_emails_sent_today', 'Emails accepted by Brevo today (requests)', report.requests);
    metric('brevo_emails_delivered_today', 'Emails delivered today', report.delivered);
    metric('brevo_emails_hard_bounced_today', 'Hard bounces today', report.hardBounces);
    metric('brevo_emails_soft_bounced_today', 'Soft bounces today', report.softBounces);
    metric('brevo_emails_blocked_today', 'Blocked emails today', report.blocked);
    metric('brevo_emails_invalid_today', 'Invalid recipients today', report.invalid);
    metric('brevo_spam_reports_today', 'Spam reports today', report.spamReports);
    for (const p of account.plan || []) {
      metric('brevo_plan_credits', 'Credits reported by /account per plan entry',
        p.credits, { type: p.type, credits_type: p.creditsType });
    }
  } catch (e) {
    ok = 0;
    console.error(new Date().toISOString(), e.message);
  }
  metric('brevo_exporter_up', '1 if the last Brevo API scrape succeeded', ok);
  metric('brevo_exporter_last_success_timestamp_seconds', 'Unix time of last successful scrape',
    ok ? Date.now() / 1000 : (cache.lastOk || 0));
  return { body: lines.join('\n') + '\n', ok };
}

http.createServer(async (req, res) => {
  if (req.url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (req.url !== '/metrics') { res.writeHead(404); return res.end(); }
  if (Date.now() - cache.at > CACHE_MS) {
    const r = await collect();
    cache = { at: Date.now(), body: r.body, lastOk: r.ok ? Date.now() / 1000 : cache.lastOk };
  }
  res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
  res.end(cache.body);
}).listen(9720, () => console.log('brevo-exporter listening on :9720'));
