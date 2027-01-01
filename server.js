// DeckPanel: HTTP server, routes, and live log streaming. No third-party packages.
import http from 'node:http';
import https from 'node:https';
import { spawn } from 'node:child_process';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync, createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { join, basename } from 'node:path';
import { cfg } from './lib/config.js';
import * as auth from './lib/auth.js';
import * as db from './lib/db.js';
import * as dep from './lib/deploy.js';
import * as gh from './lib/github.js';
import * as nginx from './lib/nginx.js';
import * as server from './lib/server-info.js';
import * as term from './lib/terminal.js';
import { checkUpdate, startUpdate, updateProgress, lastUpdate, about, lookForUpdate, waiting } from './lib/update.js';
import { acceptSocket } from './lib/ws.js';
import { addRuntime, checkLine, chosen, kindOk, listRuntimes, nodeReleases, removeRuntime, useRuntimes } from './lib/runtimes.js';
import { preparePython } from './lib/python.js';
import { brandIcon, refreshBrandIcon } from './lib/brand.js';
import { state, save, getProject, getService } from './lib/store.js';
import { startJob, getJob, jobInfo } from './lib/jobs.js';
import { run } from './lib/sys.js';
import { UserError, fail, str, slugify, randomHex, parseRepo, parseBranch, parseDomains, parsePort, relPath, oneLine, envVars } from './lib/util.js';

process.on('unhandledRejection', (e) => console.error('Unhandled:', e));

// ---------- request helpers ----------

async function readBody(req, limit) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) fail('That request is too large.', 413); chunks.push(c); }
  return Buffer.concat(chunks);
}
const cookie = (req) => /(?:^|;\s*)deckhand=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
const setCookie = (res, token, age) => res.setHeader('set-cookie', `deckhand=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${cfg.tls ? '; Secure' : ''}`);
function clientIp(req) {
  const ip = req.socket.remoteAddress ?? '';
  // Only Nginx on this server may tell us the visitor's real address.
  return /^(::ffff:)?127\.|^::1$/.test(ip) ? String(req.headers['x-real-ip'] ?? ip) : ip;
}
function json(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}
function sse(req, res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  const beat = setInterval(() => res.write(':\n\n'), 20_000);
  res.on('close', () => clearInterval(beat));
  return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// ---------- views of the state (secrets are only sent where a page needs them) ----------

const serviceView = async (p, s) => ({ ...s, env: undefined, envCount: Object.keys(envVars(s.env)).length, status: s.type === 'app' ? await dep.unitStatus(p, s) : { state: s.deployed ? 'live' : 'not deployed' } });
const projectView = async (p) => ({
  ...p, hookSecret: undefined, lastCheck: dep.checks.get(p.id) ?? null, busy: dep.isBusy(p), hook: hookInfo(p),
  runtimes: Object.fromEntries(Object.entries(state.runtimes).map(([k, r]) => [k, { default: r.default, lines: Object.keys(r.installed) }])),
  hookStale: !!p.githubHookId && p.githubHookUrl !== hookInfo(p).url,
  services: await Promise.all(p.services.map((s) => serviceView(p, s))),
});

/** The best address GitHub can reach: the panel's domain, then a project domain with HTTPS, then the server's IP. */
function hookInfo(p) {
  const { panel, host } = state.settings;
  if (panel?.ssl) return { url: `https://${panel.domain}/hook/${p.id}`, insecure: false };
  const s = p.services.find((x) => x.ssl && x.domains.length);
  if (s) return { url: `https://${s.domains[0]}/_deckhand/hook/${p.id}`, insecure: false };
  return { url: `https://${host || 'YOUR-SERVER-IP'}:${cfg.port}/hook/${p.id}`, insecure: true };
}

/** Adds the webhook, or moves it to a better address, for every project the token can reach. */
let syncing = false;
async function syncHooks(again) {
  if (syncing || !state.settings.githubToken) return;
  syncing = true;
  try {
    for (const p of [...state.projects]) {
      const hook = hookInfo(p);
      if (!p.repo.github || hook.url.includes('YOUR-SERVER-IP') || (p.githubHookId && p.githubHookUrl === hook.url)) continue;
      if (!again && p.hookTried === hook.url) continue;
      p.hookTried = hook.url;
      try { await gh.connectHook(p, hook); p.hookError = ''; } catch (e) { p.hookError = e.message; }
      save();
    }
  } finally { syncing = false; }
}

async function readService(p, body, existing) {
  const type = existing?.type ?? (body.type === 'static' ? 'static' : body.type === 'app' ? 'app' : fail('Choose what kind of service this is.'));
  const name = oneLine(body.name, 'Name');
  const id = existing?.id ?? slugify(name);
  if (!id) fail('Give the service a name.');
  if (!existing && p.services.some((s) => s.id === id)) fail('This project already has a service with that name.');
  const s = {
    dir: relPath(body.dir), install: oneLine(body.install, 'Install command'), build: oneLine(body.build, 'Build command'),
    release: oneLine(body.release, 'Before-start command'), nginxExtra: str(body.nginxExtra),
  };
  for (const k of ['node', 'python']) if (k in body) s[k] = checkLine(k, body[k]);
  if (type === 'app') {
    s.worker = !!body.worker;
    s.start = oneLine(body.start, 'Start command') || fail('Enter the start command, for example "npm start".');
    const used = await dep.usedPorts();
    if (body.port) {
      s.port = parsePort(body.port);
      if (s.port !== existing?.port && used.has(s.port)) fail(`Port ${s.port} is already in use on this server. Leave it empty to get a free one.`);
    } else { s.port = existing?.port ?? 4000; while (!existing?.port && used.has(s.port)) s.port++; }
  } else { s.publishDir = relPath(body.publishDir, 'Published folder'); s.spa = !!body.spa; }
  return existing ? s : { id, name, type, env: '', domains: [], ssl: null, installHash: null, deployed: false, ...s };
}

const serverTime = () => ({ now: Date.now(), offset: -new Date().getTimezoneOffset(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone });

// ---------- routes ----------

const routes = [];
const route = (method, path, handler, { raw = false } = {}) => routes.push({ method, parts: path.split('/').slice(1), handler, raw });
const notBusy = (p) => dep.isBusy(p) && fail('Wait for the current deploy to finish first.');

route('GET', '/api/session', () => ({ ok: true, version: cfg.version, updates: waiting }));
route('POST', '/api/password', async ({ body, res }) => {
  if (!(await auth.checkPassword(body.current))) fail('The current password is wrong.');
  await auth.setPassword(body.next);
  term.closeAll();
  setCookie(res, auth.createSession(), auth.sessionSeconds);
});

route('GET', '/api/projects', () => Promise.all(state.projects.map(projectView)));
route('POST', '/api/projects', async ({ body }) => {
  const name = oneLine(body.name, 'Name'), id = slugify(name);
  if (!/^[a-z]/.test(id)) fail('Give the project a name that starts with a letter.');
  if (state.projects.some((p) => p.id === id)) fail('A project with that name already exists.');
  const p = {
    id, name, repo: parseRepo(body.repo, body.private), branch: parseBranch(body.branch), autoDeploy: true,
    hookSecret: randomHex(24), createdAt: Date.now(), services: [], deployments: [], currentCommit: '',
  };
  state.projects.push(p); // reserve the name before the slow part
  try { await dep.createProjectFiles(p); }
  catch (e) { state.projects.splice(state.projects.indexOf(p), 1); throw e; }
  save();
  let warning = '';
  if (state.settings.githubToken && p.repo.github) {
    try {
      if (p.repo.private) await gh.addDeployKey(p);
      await gh.connectHook(p, hookInfo(p));
    } catch (e) { warning = e.message; }
    save();
  }
  return { ...(await projectView(p)), warning };
});
route('GET', '/api/projects/:id', ({ p }) => projectView(p));
route('PATCH', '/api/projects/:id', ({ p, body }) => {
  notBusy(p);
  if ('branch' in body) p.branch = parseBranch(body.branch);
  if ('autoDeploy' in body) p.autoDeploy = !!body.autoDeploy;
  if ('onlyServiceFolders' in body) p.onlyServiceFolders = !!body.onlyServiceFolders;
  save();
});
route('DELETE', '/api/projects/:id', async ({ p, body }) => {
  notBusy(p);
  if (body.confirm !== p.name) fail('Type the project name exactly to delete it.');
  await gh.disconnect(p);
  await dep.removeProjectFiles(p);
  state.projects.splice(state.projects.indexOf(p), 1); save();
});
route('POST', '/api/projects/:id/scan', ({ p }) => dep.scan(p));
route('POST', '/api/projects/:id/deploy', ({ p, body }) => {
  const sha = body.sha ? (/^[a-f0-9]{40}$/.test(body.sha) ? body.sha : fail('Unknown commit.')) : null;
  return jobInfo(dep.deploy(p, { trigger: sha ? 'rollback' : 'manual', sha, force: !!body.force }));
});
route('GET', '/api/projects/:id/deployments/:dep/log', async ({ p, params }) => {
  const d = p.deployments.find((x) => x.id === params.dep) ?? fail('That deploy does not exist.', 404);
  return { log: await dep.deployLog(d.id) };
});
route('POST', '/api/projects/:id/deployments/clear', ({ p }) => dep.clearDeploys(p));
route('GET', '/api/projects/:id/hook', ({ p }) => ({ ...hookInfo(p), secret: p.hookSecret }));
route('POST', '/api/projects/:id/hook', async ({ p }) => {
  if (!p.repo.github) fail('Automatic setup only works for GitHub repositories. Add the webhook by hand.');
  if (p.repo.private && !p.githubKeyId) await gh.addDeployKey(p).catch((e) => { if (!/already in use/i.test(e.message)) throw e; });
  await gh.connectHook(p, hookInfo(p)); p.hookError = ''; save();
});

route('POST', '/api/projects/:id/services', async ({ p, body }) => {
  notBusy(p);
  const s = await readService(p, body);
  p.services.push(s); save();
  return { id: s.id };
});
route('PATCH', '/api/projects/:id/services/:sid', async ({ p, s, body }) => {
  notBusy(p);
  Object.assign(s, await readService(p, body, s)); save();
});
route('DELETE', '/api/projects/:id/services/:sid', async ({ p, s }) => {
  notBusy(p);
  await dep.removeService(p, s);
  p.services.splice(p.services.indexOf(s), 1); save();
});
route('GET', '/api/projects/:id/services/:sid/env', ({ s }) => ({ env: s.env }));
route('PUT', '/api/projects/:id/services/:sid/env', async ({ p, s, body }) => {
  notBusy(p);
  if (typeof body.env !== 'string' || body.env.includes('\0')) fail('The environment text is not valid.');
  s.env = body.env.replace(/\r\n?/g, '\n'); save();
  return { restarted: await dep.applyEnv(p, s), count: Object.keys(envVars(s.env)).length };
});
route('PUT', '/api/projects/:id/services/:sid/domains', async ({ p, s, body }) => {
  notBusy(p);
  const domains = parseDomains(body.domains);
  if (s.worker && domains.length) fail('This service is set up as a bot or worker, so it has no web address. Change that in Setup first.');
  const taken = domains.length && await nginx.domainOwner(domains, dep.keyOf(p, s));
  if (taken) fail(taken);
  return jobInfo(dep.applyDomains(p, s, domains, !!body.https));
});
route('POST', '/api/projects/:id/services/:sid/power', async ({ p, s, body }) => {
  notBusy(p);
  if (s.type !== 'app' || !s.deployed) fail('Deploy this app first.');
  if (!['start', 'stop', 'restart'].includes(body.action)) fail('Unknown action.');
  // Stop also disables, so an app you stopped stays stopped after a reboot.
  const args = { start: ['enable', '--now'], stop: ['disable', '--now'], restart: ['restart'] }[body.action];
  await run('systemctl', [...args, dep.unitOf(p, s)]);
});
route('GET', '/api/projects/:id/services/:sid/logs', ({ p, s, req, res }) => {
  const send = sse(req, res), ac = new AbortController();
  res.on('close', () => ac.abort());
  run('journalctl', ['-u', dep.unitOf(p, s), '-n', '300', '-f', '--no-pager', '-o', 'short-iso', '--no-hostname'],
    { signal: ac.signal, timeout: 0, allowFail: true, maxBuffer: 0, onData: (t) => send('log', t) }).then(() => res.end());
  return STREAM;
});

route('GET', '/api/jobs/:job', ({ params }) => jobInfo(getJob(params.job)));
route('GET', '/api/jobs/:job/stream', ({ params, req, res }) => {
  const job = getJob(params.job), send = sse(req, res);
  send('log', job.log);
  const finish = (status) => { send('end', { status, error: job.error }); res.end(); };
  if (job.endedAt) { finish(job.status); return STREAM; }
  const listener = (event, data) => (event === 'end' ? finish(data) : send(event, data));
  job.listeners.add(listener);
  res.on('close', () => job.listeners.delete(listener));
  return STREAM;
});
route('GET', '/api/terminals', () => term.listTerminals());
function newTerminal(body) {
  const size = { cols: body.cols, rows: body.rows };
  if (!body.project) return term.openTerminal({ ...size, label: 'root', kind: 'server', cwd: process.env.DECKHAND_FAKE ? undefined : '/root' });
  const p = getProject(body.project), s = getService(p, body.service), dir = dep.serviceDir(p, s);
  if (!existsSync(dir)) fail('Deploy this service once first, so its folder exists.');
  return term.openTerminal({ ...size, label: `${p.id}/${s.id}`, kind: 'project', user: dep.userOf(p), cwd: dir, setup: useRuntimes(s), env: { HOME: join(dep.appDir(p), 'home'), USER: dep.userOf(p), ...dep.serviceEnv(s) } });
}
route('DELETE', '/api/terminals/:term', ({ params }) => { term.closeTerminal(params.term); });

route('GET', '/api/databases', async () => {
  const engines = await Promise.all(['postgres', 'mysql'].map(db.engineStatus));
  const lists = await Promise.all(engines.filter((e) => e.running).map(async (e) => db.listDatabases(e.engine).catch((err) => { e.error = err.message; return []; })));
  return { engines, databases: lists.flat(), types: db.COLUMN_TYPES, backupErrors: Object.entries(state.databases).filter(([, c]) => c.backupError).map(([k, c]) => `${k}: ${c.backupError}`) };
});
route('POST', '/api/engines/postgres/upgrade', () => jobInfo(db.upgradePostgres()));
route('POST', '/api/engines/:engine/install', ({ params }) => jobInfo(db.installEngine(db.engineOk(params.engine))));
route('POST', '/api/databases/:engine', async ({ params, body }) => ({ name: await db.createDatabase(db.engineOk(params.engine), body.name) }));
route('GET', '/api/databases/:engine/:db', async ({ d }) => ({ ...d, credentials: db.credentials(d.engine, d.name), tables: await db.listTables(d), backups: await db.listBackups(d), nextBackup: d.autoBackup ? db.nextDue(d.schedule) : null,
  usedBy: db.usersOf(d).map(({ p, s }) => `${p.name} / ${s.name}`), room: await db.backupRoom(), serverTime: serverTime() }));
route('PATCH', '/api/databases/:engine/:db', ({ d, body }) => db.setSchedule(d, body));
route('PUT', '/api/databases/:engine/:db/login', async ({ d, body }) => {
  if (body.updateProjects) for (const { p } of db.usersOf(d)) notBusy(p);
  const problems = [], users = await db.changeLogin(d, body);
  for (const { p, s } of users) await dep.applyEnv(p, s).catch((e) => problems.push(`${s.name}: ${e.message}`));
  return { updated: users.map(({ s }) => s.name), problems };
});
route('DELETE', '/api/databases/:engine/:db', ({ d, body }) => (body.confirm === d.name ? db.dropDatabase(d) : fail('Type the database name exactly to delete it.')));
route('POST', '/api/databases/:engine/:db/query', ({ d, body }) => db.query(d, body.sql));
route('POST', '/api/databases/:engine/:db/tables', async ({ d, body }) => { await db.createTable(d, body); });
route('POST', '/api/databases/:engine/:db/rows', ({ d, body }) => db.tableRows(d, str(body.schema), str(body.table), body.page, body.find));
route('GET', '/api/databases/:engine/:db/schema', ({ d }) => db.schemaOf(d));
for (const [name, fn] of Object.entries({ 'row-add': db.insertRow, 'row-change': db.updateRow, 'row-delete': db.deleteRow, 'column-add': db.addColumn, 'column-change': db.changeColumn, 'column-delete': db.dropColumn })) {
  route('POST', `/api/databases/:engine/:db/${name}`, async ({ d, body }) => { await fn(d, body); });
}
route('PUT', '/api/databases/:engine/:db/upload', ({ d, req }) => db.receiveBackup(d, req, new URL(req.url, 'http://x').searchParams.get('name') ?? ''), { raw: true });
route('POST', '/api/databases/:engine/:db/drop-table', async ({ d, body }) => {
  if (body.confirm !== body.table) fail('Type the table name exactly to delete it.');
  await db.dropTable(d, str(body.schema), str(body.table));
});
route('POST', '/api/databases/:engine/:db/backup', ({ d }) => jobInfo(startJob(`Back up ${d.name}`, async (job) => { job.step(`Backing up ${d.name}`); job.write(`Saved ${await db.backup(d)}\n`); })));
route('POST', '/api/databases/:engine/:db/restore', async ({ d, body }) => jobInfo(await db.restore(d, str(body.file))));
route('POST', '/api/databases/:engine/:db/backups/delete', ({ d, body }) => db.deleteBackups(d, body.files));
route('GET', '/api/databases/:engine/:db/backups.tar', async ({ d, req, res }) => {
  const { dir, files } = await db.backupFiles(d, new URL(req.url, 'http://x').searchParams.getAll('file'));
  res.writeHead(200, { 'content-type': 'application/x-tar', 'content-disposition': `attachment; filename="${d.name}-backups.tar"` });
  const tar = spawn('tar', ['-cf', '-', ...files], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
  tar.on('error', () => res.destroy()).on('close', (code) => (code ? res.destroy() : res.end()));
  res.on('close', () => tar.kill());
  tar.stdout.pipe(res, { end: false });
  return STREAM;
});
route('GET', '/api/databases/:engine/:db/backups/:file', async ({ d, params, res }) => {
  const path = await db.backupPath(d, params.file);
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': (await stat(path)).size, 'content-disposition': `attachment; filename="${basename(path)}"` });
  createReadStream(path).on('error', () => res.destroy()).pipe(res);
  return STREAM;
});

route('GET', '/api/server', () => server.serverInfo());
route('POST', '/api/server/port', ({ body }) => server.setPort(body));
route('POST', '/api/server/firewall', () => server.enableFirewall());
route('POST', '/api/server/restart', ({ body }) => server.restartUnit(body.unit));
route('POST', '/api/server/pm2', ({ body }) => server.pm2Action(body.id, body.action));

route('GET', '/api/runtimes', () => listRuntimes());
route('GET', '/api/runtimes/node/available', () => nodeReleases());
route('POST', '/api/runtimes/python/setup', () => jobInfo(startJob('Set up Python', async (job) => { await preparePython(job); job.write('\nPython is ready.\n'); })));
route('POST', '/api/runtimes/:kind', ({ params, body }) => jobInfo(addRuntime(kindOk(params.kind), body.line)));
route('POST', '/api/runtimes/:kind/delete', async ({ params, body }) => { await removeRuntime(kindOk(params.kind), str(body.line)); });
route('POST', '/api/runtimes/:kind/default', ({ params, body }) => {
  const kind = kindOk(params.kind);
  state.runtimes[kind].default = checkLine(kind, body.line); save();
  if (!body.redeploy) return { deploying: [] };
  // The same code again, on the new version.
  const isOld = (p, s) => s.deployed && dep.usesPython(p, s) === (kind === 'python') && !s[kind] && (s.run?.[kind]?.dir ?? '') !== (chosen(kind, s)?.dir ?? '');
  const deploying = state.projects.filter((p) => p.currentCommit && !dep.isBusy(p) && p.services.some((s) => isOld(p, s)));
  for (const p of deploying) dep.deploy(p, { sha: p.currentCommit });
  return { deploying: deploying.map((p) => p.name) };
});

const settingsView = () => ({ email: state.settings.email, githubLogin: state.settings.githubLogin, panel: state.settings.panel, host: state.settings.host, port: cfg.port, version: cfg.version });
route('GET', '/api/settings', async () => ({ ...settingsView(), ...(await about()), lastUpdate: await lastUpdate() }));
route('PUT', '/api/settings', async ({ body }) => {
  if ('email' in body) {
    const email = str(body.email);
    if (email && !/^[^\s@-][^\s@]*@[^\s@]+\.[^\s@]+$/.test(email)) fail('That email address does not look right.');
    state.settings.email = email;
  }
  if ('githubToken' in body) {
    const token = str(body.githubToken);
    if (/[^\x21-\x7e]/.test(token)) fail('That does not look like a GitHub token.');
    state.settings.githubLogin = token ? await gh.whoami(token) : '';
    state.settings.githubToken = token;
  }
  save();
  if (body.githubToken) await syncHooks(true);
  return settingsView();
});
route('GET', '/api/github/repos', () => gh.listRepos());
route('PUT', '/api/settings/panel-domain', async ({ body }) => {
  const [domain, extra] = parseDomains(body.domain);
  if (extra) fail('Use one domain for the panel.');
  if (domain) { const taken = await nginx.domainOwner([domain], 'panel'); if (taken) fail(taken); }
  return jobInfo(startJob('Panel domain', async (job) => {
    job.step('Updating Nginx');
    const site = { key: 'panel', kind: 'panel', domains: domain ? [domain] : [], ssl: null };
    await nginx.applySite(site);
    state.settings.panel = domain ? { domain, ssl: null } : null; save();
    if (!domain) return job.write('Panel domain removed.\n');
    job.step(`Requesting a certificate for ${domain}`);
    try { site.ssl = await nginx.issueCert('deckhand-panel', [domain], job); await nginx.applySite(site); }
    catch (e) {
      // The panel must never be offered over plain HTTP, so take the site away again.
      await nginx.removeSite('panel'); state.settings.panel = null; save(); throw e;
    }
    state.settings.panel = { domain, ssl: site.ssl }; save();
    return job.write(`\nDone. Open https://${domain}\n`);
  }));
});

route('GET', '/api/update', () => checkUpdate());
route('POST', '/api/update', () => startUpdate());
route('GET', '/api/update/progress', () => updateProgress());

// ---------- webhook ----------

async function webhook(req, res, id) {
  const raw = await readBody(req, 10 << 20);
  const p = state.projects.find((x) => x.id === id);
  const expected = Buffer.from(`sha256=${createHmac('sha256', p?.hookSecret ?? randomHex(24)).update(raw).digest('hex')}`);
  const given = Buffer.from(String(req.headers['x-hub-signature-256'] ?? ''));
  if (!p || given.length !== expected.length || !timingSafeEqual(given, expected)) fail('Invalid signature.', 401);
  const event = req.headers['x-github-event'];
  if (event === 'ping') { p.hookPing = Date.now(); save(); }
  if (event === 'ping') return json(res, 200, { ok: true, message: 'Connected.' });
  if (event !== 'push') return json(res, 200, { ok: true, message: 'Ignored: not a push.' });
  const text = raw.toString('utf8');
  let payload;
  try { payload = JSON.parse(text.startsWith('payload=') ? new URLSearchParams(text).get('payload') : text); } catch { fail('The payload is not valid JSON.'); }
  if (payload.ref !== `refs/heads/${p.branch}`) return json(res, 200, { ok: true, message: `Ignored: not the ${p.branch} branch.` });
  p.lastPush = { at: Date.now(), commit: String(payload.after ?? '').slice(0, 7), message: String(payload.head_commit?.message ?? '').split('\n')[0].slice(0, 120) }; save();
  if (!p.autoDeploy) return json(res, 200, { ok: true, message: 'Ignored: automatic deploys are off.' });
  if (!p.services.length) return json(res, 200, { ok: true, message: 'Ignored: nothing is set up yet.' });
  const job = dep.deploy(p, { trigger: 'push' });
  return json(res, 202, { ok: true, message: job ? 'Deploy started.' : 'Deploy queued.' });
}

// ---------- server ----------

const STREAM = Symbol('response handled');
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', woff2: 'font/woff2' };
const FILES = ['index.html', 'style.css', 'icon.svg', 'icons.svg', 'theme.js', 'app.js', 'ui.js', 'projects.js', 'databases.js', 'server.js', 'terminal.js', 'brand.js',
  'vendor/xterm.js', 'vendor/xterm.css', 'vendor/addon-fit.js', 'vendor/outfit.woff2', 'vendor/geist-mono.woff2'];
const ASSETS = Object.fromEntries(FILES.map((f) => {
  const body = readFileSync(new URL(`./public/${f}`, import.meta.url));
  return [f === 'index.html' ? '/' : `/${f}`, { body, type: TYPES[f.split('.').pop()], etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 24)}"`, gz: f.endsWith('.woff2') ? null : gzipSync(body, { level: 9 }) }];
}));

function match(method, path) {
  const parts = path.split('/').slice(1);
  for (const r of routes) {
    if (r.method !== method || r.parts.length !== parts.length) continue;
    const params = {};
    if (r.parts.every((seg, i) => (seg[0] === ':' ? ((params[seg.slice(1)] = decodeURIComponent(parts[i])), true) : seg === parts[i]))) return { handler: r.handler, params, raw: r.raw };
  }
  return null;
}

async function handle(req, res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const path = req.url.split('?')[0];

  const hook = /^\/hook\/([a-z0-9-]+)$/.exec(path);
  if (hook && req.method === 'POST') return webhook(req, res, hook[1]);

  const asset = Object.hasOwn(ASSETS, path) && ASSETS[path];
  if (asset && req.method === 'GET') {
    const headers = { 'content-type': asset.type, 'cache-control': 'no-cache', etag: asset.etag, vary: 'accept-encoding' };
    // Nginx marks the tag as weak (W/) when it compresses, so compare without that mark.
    if (String(req.headers['if-none-match'] ?? '').replace(/^W\//, '') === asset.etag) { res.writeHead(304, headers); return res.end(); }
    const gz = asset.gz && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    res.writeHead(200, { ...headers, ...(gz ? { 'content-encoding': 'gzip' } : {}) });
    return res.end(gz ? asset.gz : asset.body);
  }
  if (path === '/brand-icon' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': brandIcon().type, 'cache-control': 'max-age=3600' });
    return res.end(brandIcon().body);
  }
  if (!path.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });

  if (req.method !== 'GET') {
    // A page on another site cannot send this header, and its Origin would not match.
    const origin = req.headers.origin;
    let sameHost = true;
    if (origin) { try { sameHost = new URL(origin).host === req.headers.host; } catch { sameHost = false; } }
    if (req.headers['x-deckhand'] !== '1' || !sameHost) fail('Request blocked.', 403);
  }
  let body = {};
  if (path === '/api/login' && req.method === 'POST') {
    body = parseJson(await readBody(req, 10_000));
    setCookie(res, await auth.login(body.password, clientIp(req)), auth.sessionSeconds);
    // Remember the address the administrator uses: it is the address GitHub can use too.
    const host = String(req.headers.host ?? '').replace(/:\d+$/, '');
    if (/^[a-z0-9.-]+$/i.test(host) && host !== 'localhost' && !host.startsWith('127.') && host !== state.settings.host && host !== state.settings.panel?.domain) { state.settings.host = host; save(); }
    return json(res, 200, { ok: true });
  }
  if (!auth.validSession(cookie(req))) fail('Please sign in.', 401);
  if (path === '/api/logout' && req.method === 'POST') { auth.logout(cookie(req)); term.closeAll(); setCookie(res, '', 0); return json(res, 200, { ok: true }); }

  const m = match(req.method, path);
  if (!m) fail('Not found.', 404);
  if (req.method !== 'GET' && !m.raw) body = parseJson(await readBody(req, 2 << 20));
  const ctx = { req, res, body, params: m.params };
  if (m.params.id) ctx.p = getProject(m.params.id);
  if (m.params.sid) ctx.s = getService(ctx.p, m.params.sid);
  if (m.params.db) ctx.d = await db.findDb(m.params.engine, m.params.db);
  const result = await m.handler(ctx);
  if (result !== STREAM) json(res, 200, result ?? { ok: true });
}
function parseJson(buf) {
  if (!buf.length) return {};
  try { const v = JSON.parse(buf); if (v && typeof v === 'object') return v; } catch {}
  return fail('The request is not valid JSON.');
}

const listener = (req, res) => handle(req, res).catch((e) => {
  const status = e instanceof UserError || e.github ? e.status : e instanceof URIError ? 400 : 500;
  if (status === 500 && !(e instanceof UserError)) console.error(e);
  if (res.headersSent) return res.destroy();
  return json(res, status, { error: e instanceof UserError || e.github ? e.message : 'Something went wrong in the panel. See "deckpanel logs" on the server.' });
});

/** Terminals talk over a WebSocket. A page on another site can open one too, so its origin must be this panel. */
function upgrade(req, socket, head) {
  const refuse = (status) => socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\n\r\n`);
  socket.on('error', () => {});
  let url, sameHost = false;
  try { url = new URL(req.url, 'http://x'); sameHost = new URL(req.headers.origin).host === req.headers.host; } catch { /* refused below */ }
  if (!sameHost) return refuse('403 Forbidden');
  if (!auth.validSession(cookie(req))) return refuse('401 Unauthorized');
  if (url.pathname !== '/api/terminal') return refuse('404 Not Found');
  const ws = acceptSocket(req, socket, head);
  if (!ws) return undefined;
  try {
    const q = Object.fromEntries(url.searchParams);
    term.connect(q.id || newTerminal({ ...q, cols: Number(q.cols), rows: Number(q.rows) }).id, ws);
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    ws.send({ t: 'error', gone: e.status === 404, d: e instanceof UserError ? e.message : 'The terminal could not be opened.' }); ws.close();
  }
  return undefined;
}

dep.markInterrupted();
const app = cfg.tls
  ? https.createServer({ key: readFileSync(join(cfg.dataDir, 'tls/key.pem')), cert: readFileSync(join(cfg.dataDir, 'tls/cert.pem')) }, listener)
  : http.createServer(listener);
app.on('upgrade', upgrade);
app.requestTimeout = 3 * 3600_000; // uploading a large backup takes a while
app.listen(cfg.port, cfg.host, () => console.log(`DeckPanel ${cfg.version} is listening on port ${cfg.port}`));
setInterval(() => db.scheduledBackups().catch((e) => console.error(e)), 60_000).unref();
let checking = false;
setInterval(async () => {
  if (checking) return;
  checking = true;
  await dep.checkForPushes().catch((e) => console.error(e));
  checking = false;
}, 30_000).unref();

const background = (ms, fn) => { const go = () => Promise.resolve(fn()).catch((e) => console.error(e)); setTimeout(go, 3000).unref(); setInterval(go, ms).unref(); };
background(30 * 60_000, lookForUpdate);
background(10 * 60_000, () => syncHooks(false));
background(24 * 3600_000, refreshBrandIcon);
if (!process.env.DECKHAND_FAKE) nginx.refreshPanelSite().catch((e) => console.error(e));
