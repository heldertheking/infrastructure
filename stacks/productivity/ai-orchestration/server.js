'use strict';
// ai-orchestration: receives Kaneo webhooks and runs a CLI agent in a one-shot Docker sandbox.
// Zero dependencies (Node >= 20). Talks to Docker only through the socket proxy (DOCKER_HOST=tcp://host:port).
const http = require('node:http');
const crypto = require('node:crypto');

const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const json = (k, d) => { try { return JSON.parse(env(k, d)); } catch (e) { console.error(`bad JSON in ${k}: ${e.message}`); process.exit(1); } };

const file = JSON.parse(require('node:fs').readFileSync(env('CONFIG_FILE', '/app/config.json'), 'utf8'));
const cfg = {
  port: Number(env('PORT', '8080')),
  secret: env('WEBHOOK_SECRET', ''),
  kaneoApi: env('KANEO_API_URL', '').replace(/\/$/, ''),
  repoOwner: file.repoOwner || '',
  docker: new URL(env('DOCKER_HOST', 'tcp://docker-proxy-agents:2375').replace(/^tcp:/, 'http:')),
  image: env('SANDBOX_IMAGE', 'ai-sandbox:latest'),
  network: env('SANDBOX_NETWORK', 'agent-sandbox-net'),
  memory: Number(env('SANDBOX_MEMORY_MB', '2048')) * 1024 * 1024,
  cpus: Number(env('SANDBOX_CPUS', '2')),
  pids: Number(env('SANDBOX_PIDS', '512')),
  timeoutMs: Number(env('SANDBOX_TIMEOUT_MIN', '30')) * 60_000,
  maxConcurrent: Number(env('MAX_CONCURRENT', '2')),
  githubToken: env('GITHUB_TOKEN', ''),
  // handle -> { env: { VAR: value } } ; only the chosen agent's credentials enter its sandbox
  agents: {
    // authDir: host directory holding the CLI's saved login, bind-mounted rw at `authTarget` inside the sandbox
    claude: { kaneoKey: env('KANEO_API_KEY_CLAUDE', ''), env: pick('ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'), authDir: env('CLAUDE_AUTH_DIR', ''), authTarget: '/home/agent/.claude' },
    antigravity: { kaneoKey: env('KANEO_API_KEY_ANTIGRAVITY', ''), env: pick('GEMINI_API_KEY'), authDir: env('ANTIGRAVITY_AUTH_DIR', ''), authTarget: '/home/agent/.gemini/antigravity-cli' },
  },
  assignees: {}, // Kaneo user id -> agent handle; filled at startup from each agent key's /user/me
  projects: file.projects || {},   // Kaneo project name or id -> { repo, branch }
  alert: { projectName: '', projectId: '', assigneeId: '', status: 'to-do', ...(file.alert || {}) },
  maxRunsPerHour: Number(file.maxRunsPerHour || 10),
  // board columns (slug or name, compared loosely): Inbox -> Ready -> In Progress -> Review -> Test -> Done
  statuses: { ready: 'ready', inProgress: 'in-progress', review: 'review', ...(file.statuses || {}) },
  createPullRequests: file.createPullRequests !== false,
  debug: env('DEBUG', '') === '1',
};
function pick(...names) { const o = {}; for (const n of names) if (process.env[n]) o[n] = process.env[n]; return o; }

const botIds = new Set(); // Kaneo user ids of our own agent users
const MENTION_RE = new RegExp(`(^|[^\\w])@(${Object.keys(cfg.agents).join('|')})\\b`, 'i');
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------- Docker (via socket proxy) ----------
function docker(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: cfg.docker.hostname, port: cfg.docker.port, method, path,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 400) return reject(new Error(`docker ${method} ${path} -> ${res.statusCode}: ${text.slice(0, 300)}`));
        resolve(text);
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function runSandbox(name, agent, envVars, binds) {
  const created = JSON.parse(await docker('POST', `/containers/create?name=${encodeURIComponent(name)}`, {
    Image: cfg.image,
    Tty: true, // merged raw log stream, no multiplex framing
    Env: Object.entries(envVars).map(([k, v]) => `${k}=${v}`),
    Labels: { 'ai-orchestration': 'sandbox', 'ai-orchestration.agent': agent },
    HostConfig: {
      NetworkMode: cfg.network,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      ReadonlyRootfs: true,
      Tmpfs: { '/work': 'rw,exec,size=2g,uid=1000', '/home/agent': 'rw,exec,size=512m,uid=1000',
        // parent of the antigravity login mount: without it Docker creates ~/.gemini as root and agy cannot write ~/.gemini/config
        '/home/agent/.gemini': 'rw,exec,size=64m,uid=1000', '/tmp': 'rw,size=256m' },
      Memory: cfg.memory, MemorySwap: cfg.memory,
      NanoCpus: Math.round(cfg.cpus * 1e9),
      PidsLimit: cfg.pids,
      Privileged: false, Binds: binds,
    },
  }));
  const id = created.Id;
  let timedOut = false;
  try {
    await docker('POST', `/containers/${id}/start`);
    const timer = setTimeout(() => { timedOut = true; docker('POST', `/containers/${id}/kill`).catch(() => {}); }, cfg.timeoutMs);
    const waited = JSON.parse(await docker('POST', `/containers/${id}/wait`));
    clearTimeout(timer);
    const logs = await docker('GET', `/containers/${id}/logs?stdout=1&stderr=1&tail=400`);
    return { exitCode: waited.StatusCode, timedOut: timedOut || waited.StatusCode === 124, logs };
  } finally {
    await docker('DELETE', `/containers/${id}?force=1&v=1`).catch((e) => log('cleanup failed', e.message));
  }
}

// Remove sandboxes left behind by a previous orchestrator process (restart mid-run).
async function cleanupOrphans() {
  const filters = encodeURIComponent(JSON.stringify({ label: ['ai-orchestration=sandbox'] }));
  const list = JSON.parse(await docker('GET', `/containers/json?all=1&filters=${filters}`));
  for (const c of list) {
    await docker('DELETE', `/containers/${c.Id}?force=1&v=1`).then(() => log('removed orphaned sandbox', c.Names?.[0]), (e) => log('orphan cleanup failed', e.message));
  }
}

// ---------- Kaneo API ----------
// `agent` selects whose API key (and therefore which Kaneo user) acts; default is any configured key.
async function kaneo(method, path, body, agent) {
  const key = cfg.agents[agent]?.kaneoKey || Object.values(cfg.agents).find((a) => a.kaneoKey)?.kaneoKey;
  const res = await fetch(`${cfg.kaneoApi}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`kaneo ${method} ${path} -> ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json().catch(() => ({}));
}
// A failed run whose output looks like an expired/missing login opens one ticket for the admin.
const AUTH_ERR_RE = /not logged in|please (run )?\/?(login|log in|sign in)|invalid[_ ](api[_ ]key|credentials|grant)|authentication[_ ](failed|error)|unauthori[sz]ed|\b401\b|token[^\n]{0,40}expired|expired[^\n]{0,40}token|re-?authenticate|\/login/i;
const alerted = new Set(); // agents with an open re-login ticket; cleared by the next successful run
// Resolve a project name to its id (response shapes are undocumented, so collect {id,name} objects).
async function resolveProjectId(name) {
  const collect = (root) => { const out = []; const w = (n) => { if (Array.isArray(n)) n.forEach(w); else if (n && typeof n === 'object') { if (n.id) out.push(n); Object.values(n).forEach(w); } }; w(root); return out; };
  for (const ws of collect(await kaneo('GET', '/workspace'))) {
    const hit = collect(await kaneo('GET', `/project?workspaceId=${ws.id}`)).find((p) => p.name === name);
    if (hit) return hit.id;
  }
  throw new Error(`project "${name}" not found`);
}
const DONE_RE = /^(done|closed|archived|cancel+ed|completed|resolved)$/i;
// Looks for an open ticket with this exact title, assigned to the admin, in the alert project.
// The board response shape is not documented, so collect every {id,title} object in it.
async function hasOpenAlert(title) {
  const found = [];
  const walk = (n) => { if (Array.isArray(n)) n.forEach(walk); else if (n && typeof n === 'object') { if (n.id && n.title) found.push(n); Object.values(n).forEach(walk); } };
  walk(await kaneo('GET', `/task/tasks/${cfg.alert.projectId}?page=1&limit=100`));
  return found.some((t) => t.title === title
    && (!cfg.alert.assigneeId || t.userId === cfg.alert.assigneeId)
    && !DONE_RE.test(String(t.status || t.statusName || '')));
}
async function alertRelogin(agent, sample) {
  if (alerted.has(agent)) return;
  try { cfg.alert.projectId ||= await resolveProjectId(cfg.alert.projectName); } catch (e) { log('alert project lookup failed:', e.message); }
  if (!cfg.alert.projectId) { log('auth failure for', agent, 'but alert project could not be resolved'); return; }
  const title = `Re-login required: ${agent} agent`;
  alerted.add(agent);
  try {
    if (await hasOpenAlert(title)) { log('re-login ticket already open for', agent); return; }
  } catch (e) { log('open-ticket lookup failed, creating anyway:', e.message); }
  const t = cfg.agents[agent];
  const how = t.authDir
    ? `On the server run:\n\ndocker run -it --rm --entrypoint ${agent === 'claude' ? 'claude' : 'agy'} -v ${t.authDir}:${t.authTarget} ai-sandbox:latest\n\nand log in again (Claude: /login).`
    : 'Update the API key / token variable for this agent in Komodo and redeploy the productivity stack.';
  try {
    await kaneo('POST', `/task/${cfg.alert.projectId}`, {
      title,
      description: `The ${agent} sandbox failed with what looks like an expired or missing login.\n\n${how}\n\nLast output:\n${String(sample).slice(-800)}`,
      priority: 'high',
      status: cfg.alert.status,
      ...(cfg.alert.assigneeId ? { userId: cfg.alert.assigneeId } : {}),
    }, agent);
    log('re-login ticket created for', agent);
  } catch (e) { alerted.delete(agent); log('could not create re-login ticket', e.message); }
}
const comment = (taskId, text, agent) => kaneo('POST', `/comment/${taskId}`, { content: text.slice(0, 10000) }, agent);

// ---------- Board + GitHub helpers ----------
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
async function setStatus(taskId, status, agent) {
  try { await kaneo('PUT', `/task/status/${taskId}`, { status }, agent); }
  catch (e) { log(`could not move ${taskId} to ${status}: ${e.message.slice(0, 160)}`); }
}
const repoParts = (url) => /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url || '')?.slice(1, 3);
async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${cfg.githubToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'ai-orchestration', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
async function findPr(owner, repo, branch) {
  const r = await gh('GET', `/repos/${owner}/${repo}/pulls?head=${owner}:${encodeURIComponent(branch)}&state=open`);
  return r.status === 200 && r.json?.[0] ? r.json[0] : null;
}
// Opens a PR for the agent's branch if it was pushed and none is open; returns its URL or null.
async function ensurePr(project, branch, task, agent) {
  if (!cfg.createPullRequests || !cfg.githubToken) return null;
  const parts = repoParts(project.repo); if (!parts) return null;
  const [owner, repo] = parts;
  try {
    if ((await gh('GET', `/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}`)).status !== 200) return null; // nothing pushed
    const existing = await findPr(owner, repo, branch);
    if (existing) return existing.html_url;
    const base = project.branch || (await gh('GET', `/repos/${owner}/${repo}`)).json?.default_branch;
    const r = await gh('POST', `/repos/${owner}/${repo}/pulls`, { title: `${task.title} (#${task.number})`, head: branch, base, body: `Ticket: ${task.url || ''}\n\nOpened by ${agent}.` });
    if (r.status === 201) return r.json.html_url;
    log('PR creation failed', r.status, JSON.stringify(r.json).slice(0, 200));
  } catch (e) { log('PR step failed', e.message); }
  return null;
}
// Review feedback on the agent's open PR, for rework runs.
async function prFeedback(project, branch) {
  const parts = repoParts(project.repo); if (!parts || !cfg.githubToken) return '';
  const [owner, repo] = parts;
  try {
    const pr = await findPr(owner, repo, branch); if (!pr) return '';
    const base = `/repos/${owner}/${repo}`;
    const [reviews, inline, issue] = await Promise.all([
      gh('GET', `${base}/pulls/${pr.number}/reviews`), gh('GET', `${base}/pulls/${pr.number}/comments`), gh('GET', `${base}/issues/${pr.number}/comments`)]);
    const lines = [];
    for (const r of reviews.json || []) if (r.body) lines.push(`[review by ${r.user?.login}, ${r.state}] ${r.body}`);
    for (const c of inline.json || []) lines.push(`[${c.user?.login} on ${c.path}${c.line ? ':' + c.line : ''}] ${c.body}`);
    for (const c of issue.json || []) lines.push(`[${c.user?.login}] ${c.body}`);
    return `Pull request ${pr.html_url}\n${lines.join('\n')}`.slice(0, 8000);
  } catch (e) { log('feedback fetch failed', e.message); return ''; }
}

// ---------- Job handling ----------
const running = new Set();
const queue = [];
let active = 0;

const runTimes = []; // start timestamps of accepted runs, for the hourly cap
function enqueue(job) {
  const key = `${job.task.id}:${job.agent}`;
  if (running.has(key)) { log('skip, already queued/running', key); return; }
  const now = Date.now();
  while (runTimes.length && now - runTimes[0] > 3_600_000) runTimes.shift();
  if (runTimes.length >= cfg.maxRunsPerHour) {
    log('rate limit reached, rejecting', key);
    comment(job.task.id, `I'm at my limit of ${cfg.maxRunsPerHour} runs per hour. Mention me again a bit later.`, job.agent).catch((e) => log(e.message));
    return;
  }
  runTimes.push(now);
  running.add(key);
  queue.push({ ...job, key });
  pump();
}
function pump() {
  while (active < cfg.maxConcurrent && queue.length) {
    const job = queue.shift();
    active++;
    handle(job).catch((e) => log('job error', job.key, e.message)).finally(() => { active--; running.delete(job.key); pump(); });
  }
}

function buildPrompt(job, full) {
  const t = full || {};
  return [
    `You are working on ticket #${job.task.number}: ${job.task.title}`,
    `Ticket URL: ${job.task.url || ''}`,
    `Status: ${job.task.statusName || job.task.status || ''}`,
    '',
    'Description:',
    t.description || '(none)',
    '',
    job.trigger === 'comment'
      ? `You were mentioned in this comment by ${job.actor || 'a user'}; answer or act on it:\n${job.commentText}`
      : job.trigger === 'rework'
        ? `This ticket was sent back from Review. Your branch already exists and is checked out; fix exactly the points raised below on it, nothing else.\n\nFeedback:\n${job.feedback || '(no pull request feedback found; check the ticket and your last changes)'}`
        : 'You were assigned this ticket. Implement it.',
    '',
    'Work in the checked-out repository. If code changes are needed, commit them on the current branch and push it.',
    'Your final message is posted verbatim as the ticket comment, so write it for the reader:',
    '- If you were asked a question or for information, just answer it, directly and briefly. No preamble, no summary of what you looked at.',
    '- If you only looked around and changed nothing, do not write a work summary.',
    '- Only if you actually changed something: one to three lines on what you changed, plus the branch name if you pushed. Mention anything needing human attention.',
    '- Often a single line is enough. Do not pad.',
    'Never print secrets.',
  ].join('\n');
}

async function handle(job) {
  const { task, agent } = job;
  // Any project works: explicit overrides in config.json, else <repoOwner>/<project-name-slug> on its default branch.
  const slug = String(job.projectName || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  const project = cfg.projects[job.projectName] || cfg.projects[job.projectId]
    || (cfg.repoOwner && slug ? { repo: `https://github.com/${cfg.repoOwner}/${slug}.git` } : null);
  if (!project) {
    await comment(task.id, `${agent} cannot run: project "${job.projectName}" (${job.projectId}) has no repository in config.json.`, agent);
    return;
  }
  let full = null;
  try { full = await kaneo('GET', `/task/${task.id}`); } catch (e) { log('task fetch failed', e.message); }

  const branch = `ai/${agent}-${task.number}`;
  const lifecycle = job.trigger === 'assignment' || job.trigger === 'rework'; // moves the ticket across the board
  const previousStatus = task.status;
  if (lifecycle) {
    await setStatus(task.id, cfg.statuses.inProgress, agent);
    if (job.trigger === 'rework') job.feedback = await prFeedback(project, branch);
  }
  const restore = () => (lifecycle && previousStatus ? setStatus(task.id, previousStatus, agent) : null);
  const name = `sandbox-${agent}-${task.number}-${Date.now().toString(36)}`;
  // One comment per job: posted now as a placeholder, edited in place with the final answer.
  const placeholder = await comment(task.id, 'I started work on this, this can take a moment.', agent).catch((e) => { log(e.message); return null; });
  const finish = async (text) => {
    if (placeholder?.id) {
      try { await kaneo('PUT', `/comment/${placeholder.id}`, { content: text.slice(0, 10000) }, agent); return; }
      catch (e) { log('comment edit failed, posting new one:', e.message); }
    }
    await comment(task.id, text, agent);
  };
  log('start', name);

  try {
    const r = await runSandbox(name, agent, {
      AGENT: agent,
      AGENT_PROMPT: buildPrompt(job, full),
      REPO_URL: project.repo,
      BASE_BRANCH: project.branch || '',
      WORK_BRANCH: branch,
      AGENT_TIMEOUT_SEC: String(Math.max(60, Math.floor(cfg.timeoutMs / 1000) - 90)), // inside-the-container limit, fires before the orchestrator's kill
      GITHUB_TOKEN: cfg.githubToken,
      ...cfg.agents[agent].env,
    }, cfg.agents[agent].authDir ? [`${cfg.agents[agent].authDir}:${cfg.agents[agent].authTarget}:rw`] : []);
    const marker = r.logs.lastIndexOf('----RESULT----');
    let out = (marker >= 0 ? r.logs.slice(marker + 14) : r.logs.slice(-3000)).trim();
    // never echo configured secrets back into tickets
    for (const v of [cfg.githubToken, ...Object.values(cfg.agents[agent].env)]) if (v) out = out.split(v).join('***');
    if (r.exitCode === 0 && !r.timedOut) alerted.delete(agent);
    if (r.exitCode !== 0 && !r.timedOut && AUTH_ERR_RE.test(out)) {
      await alertRelogin(agent, out);
      await restore();
      await finish(`I could not run: my login has expired. A re-login ticket has been opened for the admin; mention me again afterwards.`);
      return;
    }
    const ok = r.exitCode === 0 && !r.timedOut;
    const status = r.timedOut ? 'timed out' : ok ? 'finished' : `failed (exit ${r.exitCode})`;
    if (ok && lifecycle) {
      const pr = await ensurePr(project, branch, task, agent);
      await finish(`${out.slice(-6000) || 'Done.'}${pr ? `\n\nPull request: ${pr}` : ''}`);
      await setStatus(task.id, cfg.statuses.review, agent); // from here only a person moves it on
    } else {
      if (!ok) await restore();
      await finish(ok ? (out.slice(-6000) || 'Done.') : `I ${status}.\n\n${out.slice(-6000) || '(no output)'}`);
    }
    log('done', name, status);
  } catch (e) {
    await restore();
    await finish(`I could not run: ${e.message.slice(0, 300)}`).catch(() => {});
    throw e;
  }
}

// ---------- Webhook ----------
function verify(raw, header) {
  if (!cfg.secret) return false;
  const expected = crypto.createHmac('sha256', cfg.secret).update(raw).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(header || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function route(ev) {
  const task = ev.task || {};
  if (ev.event === 'task.status_changed') {
    // Review -> Ready by a person on a ticket assigned to an agent: start again and fix the review points
    if (botIds.has(ev.actor?.id)) return null;
    if (norm(ev.data?.oldStatus) !== norm(cfg.statuses.review) || norm(ev.data?.newStatus) !== norm(cfg.statuses.ready)) return null;
    const full = await kaneo('GET', `/task/${task.id}`);
    const agent = cfg.assignees[full.userId];
    if (!agent) return null;
    return { agent, trigger: 'rework', actor: ev.actor?.name, task, projectId: ev.project?.id, projectName: ev.project?.name };
  }
  if (ev.event === 'task.comment_created') {
    const text = String(ev.data?.comment || '');
    if (botIds.has(ev.actor?.id)) return null; // comments by the agent users themselves never trigger anything
    // Kaneo renders a picked mention as <kaneo-mention id="<userId>" label="Name">; plain "@claude" works too.
    const MENTION_TAG = /<kaneo-mention([^>]*)>\s*<\/kaneo-mention>/gi;
    const attr = (attrs, k) => new RegExp(`${k}="([^"]*)"`).exec(attrs)?.[1];
    let agent = null;
    for (const m of text.matchAll(MENTION_TAG)) { const id = attr(m[1], 'id'); if (cfg.assignees[id]) { agent = cfg.assignees[id]; break; } }
    if (!agent) { const m = MENTION_RE.exec(text); if (m) agent = m[2].toLowerCase(); }
    if (!agent) return null;
    const clean = text.replace(MENTION_TAG, (_, attrs) => `@${attr(attrs, 'label') || 'user'}`);
    return { agent, trigger: 'comment', commentText: clean, actor: ev.actor?.name, task, projectId: ev.project?.id, projectName: ev.project?.name };
  }
  if (ev.event === 'task.created') {
    // new ticket already assigned to an agent: start it like an assignment
    if (botIds.has(ev.actor?.id)) return null;
    const full = await kaneo('GET', `/task/${task.id}`);
    const agent = cfg.assignees[full.userId];
    if (!agent || !cfg.agents[agent]) return null;
    return { agent, trigger: 'assignment', actor: ev.actor?.name, task, projectId: ev.project?.id, projectName: ev.project?.name };
  }
  if (ev.event === 'task.assignee_changed') {
    // exact field name for the new assignee is undocumented, so accept the likely candidates
    const d = ev.data || {};
    const id = d.assigneeId || d.newAssigneeId || d.newAssignee?.id || d.assignee?.id || d.to?.id || d.to;
    const agent = cfg.assignees[id];
    if (!agent || !cfg.agents[agent]) return null;
    return { agent, trigger: 'assignment', actor: ev.actor?.name, task, projectId: ev.project?.id, projectName: ev.project?.name };
  }
  return null;
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') { res.writeHead(200).end('ok'); return; }
  if (req.method !== 'POST' || req.url !== '/webhook') { res.writeHead(404).end(); return; }
  const chunks = []; let size = 0;
  req.on('data', (c) => { size += c.length; if (size > 1_000_000) req.destroy(); else chunks.push(c); });
  req.on('end', () => {
    const raw = Buffer.concat(chunks);
    if (!verify(raw, req.headers['x-kaneo-signature'])) { log('rejected: bad signature'); res.writeHead(401).end(); return; }
    let ev;
    try { ev = JSON.parse(raw.toString('utf8')); } catch { res.writeHead(400).end(); return; }
    if (cfg.debug) log('event', JSON.stringify(ev));
    res.writeHead(202).end();
    Promise.resolve().then(() => route(ev)).then((job) => { if (job) enqueue(job); else log('ignored', ev.event); }).catch((e) => log('route error', e.message));
  });
});

if (!cfg.secret || !cfg.kaneoApi || !Object.values(cfg.agents).some((a) => a.kaneoKey)) { console.error('WEBHOOK_SECRET, KANEO_API_URL and at least one KANEO_API_KEY_<AGENT> are required'); process.exit(1); }
// Each agent key identifies its own Kaneo user: that is both its assignee id and part of the loop guard.
for (const [name, a] of Object.entries(cfg.agents)) {
  if (!a.kaneoKey) continue;
  (async () => {
    for (let i = 1; i <= 12; i++) { // Kaneo may still be starting
      try {
        const u = await kaneo('GET', '/user/me', undefined, name);
        botIds.add(u.id); cfg.assignees[u.id] = name; log(`agent ${name} = kaneo user ${u.id}`); return;
      } catch (e) {
        log(`user/me failed for ${name} (try ${i}/12): ${e.message.slice(0, 120)}`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  })();
}
cleanupOrphans().catch((e) => log('orphan cleanup skipped:', e.message));
server.listen(cfg.port, () => log(`listening on :${cfg.port}, agents: ${Object.keys(cfg.agents).join(', ')}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
