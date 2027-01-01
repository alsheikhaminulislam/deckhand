import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'deckhand-'));
const at = (n) => join(dir, n), PORT = 18787, BASE = `http://127.0.0.1:${PORT}`;
Object.assign(process.env, {
  DECKHAND_FAKE: resolve(import.meta.dirname, 'fake-system.js'), DECKHAND_TLS: '0', DECKHAND_HOST: '127.0.0.1', DECKHAND_PORT: String(PORT),
  DECKHAND_DATA: at('data'), DECKHAND_APPS: at('apps'), DECKHAND_ETC: at('etc'), DECKHAND_NGINX: at('nginx'), DECKHAND_SYSTEMD: at('systemd'),
  DECKHAND_LETSENCRYPT: '/etc/letsencrypt', DECKHAND_BACKUPS: at('backups'), DECKHAND_ACME: at('acme'),
});
mkdirSync(at('nginx/sites-enabled'), { recursive: true });
writeFileSync(at('nginx/sites-enabled/old-site'), 'server { server_name taken.example.com; }');

const u = await import('../lib/util.js');
const { render } = await import('../lib/nginx.js');
const { suggest } = await import('../lib/deploy.js');
const { createTableSql, lastDue, nextDue, replaceLogin } = await import('../lib/db.js');
const { explain } = await import('../lib/explain.js');
const { checkForPushes } = await import('../lib/deploy.js');
const { setPassword } = await import('../lib/auth.js');
const { calls, fake } = await import('./fake-system.js');
await setPassword('correct horse battery');
await import('../server.js');
after(() => { rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(process.exitCode ?? 0), 200); });

let cookie = '';
async function call(method, path, body, headers = {}) {
  const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'x-deckhand': '1', cookie, ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, data: await r.json(), setCookie: r.headers.get('set-cookie') };
}
async function jobEnd(id) {
  for (let i = 0; i < 100; i++) { const { data } = await call('GET', `/jobs/${id}`); if (data.status !== 'running') return data; await u.sleep(50); }
  throw new Error('job did not finish');
}

test('input checks reject anything that could reach a config file or shell', () => {
  assert.throws(() => u.parseDomains('a.com;return'));
  assert.deepEqual(u.parseDomains('https://A.com/x, www.a.com'), ['a.com', 'www.a.com']);
  for (const bad of ['../x', 'a/../b', 'a b', 'a;b', 'a\nb', 'a//b']) assert.throws(() => u.relPath(bad), bad);
  assert.equal(u.relPath('./backend/'), 'backend');
  for (const bad of ['--upload-pack=x', 'a..b', '-x', 'a b']) assert.throws(() => u.parseBranch(bad), bad);
  for (const bad of ['ext::sh -c x', 'file:///etc', '-o x', 'https://x.com/$(id)']) assert.throws(() => u.parseRepo(bad), bad);
});

test('repository addresses', () => {
  assert.equal(u.parseRepo('me/app', true).url, 'git@github.com:me/app.git');
  assert.equal(u.parseRepo('https://github.com/me/app.git', false).url, 'https://github.com/me/app.git');
  assert.equal(u.parseRepo('git@github.com:me/my.app.git', true).github, 'me/my.app');
});

test('environment text becomes safe systemd lines', () => {
  const v = u.envVars('A=1\n# note\nKEY="a b"\nRAW=\'x"y$z`\\\'\n');
  assert.deepEqual(v, { A: '1', KEY: 'a b', RAW: 'x"y$z`\\' });
  assert.equal(u.systemdEnv({ RAW: v.RAW }), 'RAW="x\\"y\\$z\\`\\\\"\n');
});

test('database output parsing', () => {
  assert.deepEqual(u.parseCsv('a,b\n"x, ""y""",\n"two\nlines",z\n'), [['a', 'b'], ['x, "y"', ''], ['two\nlines', 'z']]);
  assert.deepEqual(u.parseMysqlBatch('a\tb\nx\\ty\t\\\\n\n'), [['a', 'b'], ['x\ty', '\\n']]);
});

test('nginx sites', () => {
  const s = { key: 'p.s', kind: 'static', root: '/srv/x', spa: true, domains: ['a.com'], ssl: null };
  const plain = render(s, false);
  assert.match(plain, /listen 80;/); assert.doesNotMatch(plain, /443|\[::\]/); assert.match(plain, /location ~ \/\\\.\(\?!well-known\/\) \{ deny all; \}/);
  const tls = render({ ...s, ssl: { name: 'c' }, kind: 'proxy', port: 4001 }, true);
  assert.match(tls, /return 301 https/); assert.match(tls, /live\/c\/fullchain\.pem/); assert.match(tls, /proxy_pass http:\/\/127\.0\.0\.1:4001;/);
  for (const t of [plain, tls]) assert.equal(t.split('{').length, t.split('}').length);
});

test('service suggestions', () => {
  assert.equal(suggest('web', ['package.json'], { scripts: { build: 'vite build' }, devDependencies: { vite: '7' } }).publishDir, 'dist');
  assert.equal(suggest('api', ['package.json'], { scripts: { start: 'node x', migrate: 'y' } }).release, 'npm run migrate');
  assert.equal(suggest('docs', ['README.md'], null), null);
});

test('create table SQL', () => {
  assert.equal(createTableSql('postgres', { name: 't', columns: [{ name: 'id', type: 'bigserial', primary: true }, { name: 'n', type: 'text', required: true }] }),
    'CREATE TABLE "t" (\n  "id" bigserial NOT NULL,\n  "n" text NOT NULL,\n  PRIMARY KEY ("id")\n);');
  assert.throws(() => createTableSql('postgres', { name: 't"; DROP', columns: [] }));
  assert.throws(() => createTableSql('mysql', { name: 't', columns: [{ name: 'a', type: 'int); DROP TABLE x' }] }));
});

test('sign-in is required, and cross-site requests are blocked', async () => {
  assert.equal((await call('GET', '/projects')).status, 401);
  assert.equal((await call('POST', '/login', { password: 'nope' })).status, 401);
  const ok = await call('POST', '/login', { password: 'correct horse battery' });
  assert.match(ok.setCookie, /HttpOnly; SameSite=Strict/);
  cookie = ok.setCookie.split(';')[0];
  assert.equal((await call('GET', '/projects')).status, 200);
  assert.equal((await call('POST', '/projects', {}, { 'x-deckhand': '' })).status, 403);
  assert.equal((await call('POST', '/projects', {}, { origin: 'https://evil.example' })).status, 403);
});

test('a project with an API and a website, from creation to push deploy', async () => {
  const made = await call('POST', '/projects', { name: 'My Shop', repo: 'me/shop', private: true, branch: 'main' });
  assert.equal(made.status, 200, made.data.error);
  const P = '/projects/my-shop';
  const found = (await call('POST', `${P}/scan`)).data.found;
  assert.deepEqual(found.map((f) => [f.dir, f.type]), [['backend', 'app'], ['frontend', 'static'], ['web', 'static']]);
  for (const f of found.slice(0, 2)) assert.equal((await call('POST', `${P}/services`, f)).status, 200);
  assert.equal((await call('PUT', `${P}/services/backend/env`, { env: 'PORT=1\r\nSECRET=a$b\r\n' })).data.count, 2);

  const end = await jobEnd((await call('POST', `${P}/deploy`)).data.id);
  assert.equal(end.status, 'success', end.error);
  const env = readFileSync(at('etc/env/my-shop.backend.env'), 'utf8');
  assert.match(env, /SECRET="a\\\$b"/); assert.match(env, /PORT="4000"/);
  const unit = readFileSync(at('systemd/deckhand-app-my-shop.backend.service'), 'utf8');
  assert.match(unit, /User=dh-my-shop/); assert.match(unit, /Restart=always/);
  assert.ok(calls.some((c) => c.input === 'PORT=1\nSECRET=a$b\n' && c.user === 'dh-my-shop'), '.env written by the project account');
  for (const c of calls.filter((x) => ['git', '/bin/bash', 'ssh-keygen'].includes(x.cmd))) assert.equal(c.user, 'dh-my-shop', 'repository code never runs as root');

  const text = JSON.stringify((await call('GET', P)).data);
  assert.doesNotMatch(text, /hookSecret|a\$b/);

  assert.match((await call('PUT', `${P}/services/backend/domains`, { domains: 'taken.example.com' })).data.error, /outside Deckhand/);
  const dom = await call('PUT', `${P}/services/backend/domains`, { domains: 'api.example.com', https: true });
  const de = await jobEnd(dom.data?.id); assert.equal(de.status, 'success', de.error);
  assert.match(readFileSync(at('nginx/sites-available/deckhand-my-shop.backend.conf'), 'utf8'), /live\/deckhand-my-shop\.backend\/fullchain/);

  const hook = (await call('GET', `${P}/hook`)).data;
  assert.equal(hook.url, 'https://api.example.com/_deckhand/hook/my-shop');
  const push = (ref, secret) => { const body = JSON.stringify({ ref }); return fetch(`${BASE}/hook/my-shop`, { method: 'POST', body, headers: { 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } }); };
  assert.equal((await push('refs/heads/main', 'wrong')).status, 401);
  assert.equal((await push('refs/heads/other', hook.secret)).status, 200);
  assert.equal((await push('refs/heads/main', hook.secret)).status, 202);
  for (let i = 0; i < 50 && (await call('GET', P)).data.busy; i++) await u.sleep(50);
  const latest = (await call('GET', P)).data.deployments[0];
  assert.deepEqual([latest.trigger, latest.status], ['push', 'success']);
});

test('new commits are found without a webhook, and only once', async () => {
  const count = async () => (await call('GET', '/projects/my-shop')).data.deployments.length;
  const before = await count();
  await checkForPushes(); assert.equal(await count(), before, 'nothing new');
  fake.remote = 'b'.repeat(40);
  await checkForPushes(); assert.equal(await count(), before + 1);
  for (let i = 0; i < 50 && (await call('GET', '/projects/my-shop')).data.busy; i++) await u.sleep(50);
  fake.remote = 'a'.repeat(40);
  await checkForPushes(); assert.equal(await count(), before + 1);
  await call('PATCH', '/projects/my-shop', { autoDeploy: false });
  fake.remote = 'c'.repeat(40);
  await checkForPushes(); assert.equal(await count(), before + 1, 'switched off');
});

test('a start clears old crash counts first', () => {
  const unit = 'deckhand-app-my-shop.backend.service', order = calls.filter((c) => c.cmd === 'systemctl' && c.args.includes(unit)).map((c) => c.args[0]);
  assert.ok(order.indexOf('reset-failed') > -1 && order.indexOf('reset-failed') < order.indexOf('start'));
});

test('start errors become one plain sentence', () => {
  assert.match(explain('Error: CREDENTIALS_KEY must be 32 random bytes in base64. See API/.env.example'), /CREDENTIALS_KEY must be/);
  assert.match(explain('Error: No database configured. Set DATABASE_URL'), /Insert database login/);
  assert.match(explain('error: password authentication failed for user "shop"'), /login of "shop"/);
  assert.match(explain("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'pg' imported from x"), /"pg" was not found/);
  assert.match(explain('  ON DELETE SET NULL (team_id)\n);\n\nsyntax error at or near "("\n'), /PostgreSQL 15 or newer/);
  assert.equal(explain('Listening on port 4000\nnpm warn deprecated x'), '');
});

test('an old PostgreSQL can be upgraded', async () => {
  const pg = (await call('GET', '/databases')).data.engines[0];
  assert.deepEqual([pg.version, pg.upgradeTo], ['14.15', 18]);
  assert.equal((await call('POST', '/engines/postgres/upgrade', {})).status, 200);
  await u.sleep(100);
  assert.ok(calls.some((c) => c.cmd === 'bash' && /postgres\.sh$/.test(c.args[0]) && c.args[1] === 'upgrade'));
});

test('terminals', async () => {
  assert.equal((await fetch(`${BASE}/api/terminals`)).status, 401);
  const t = (await call('POST', '/terminals', { cols: 90, rows: 20 })).data;
  const res = await fetch(`${BASE}/api/terminals/${t.id}/stream`, { headers: { cookie } });
  const reader = res.body.getReader(); let seen = '';
  const until = async (text) => { while (!seen.includes(text)) { const { value, done } = await reader.read(); if (done) break; seen += Buffer.from(value).toString(); } assert.ok(seen.includes(text), seen); };
  await call('POST', `/terminals/${t.id}/input`, { data: 'uptime\r' });
  await until('ran: uptime');
  assert.ok(!seen.includes('7777'), 'the device name is not shown');
  await call('POST', `/terminals/${t.id}/size`, { cols: 120, rows: 30 });
  assert.deepEqual(calls.findLast((c) => c.cmd === 'stty').args, ['-F', '/dev/pts/7', 'cols', '120', 'rows', '30']);
  const own = (await call('POST', '/terminals', { project: 'my-shop', service: 'backend' })).data;
  assert.equal(calls.findLast((c) => c.cmd === 'script').user, 'dh-my-shop');
  await call('DELETE', `/terminals/${t.id}`); await call('DELETE', `/terminals/${own.id}`);
  await until('event: end');
  assert.deepEqual((await call('GET', '/terminals')).data, []);
});

test('backup times', () => {
  const at = (s) => new Date(s), day = { every: 24, at: '03:00' };
  assert.deepEqual(lastDue(day, at('2027-01-05T02:59')), at('2027-01-04T03:00'));
  assert.deepEqual(lastDue(day, at('2027-01-05T03:00')), at('2027-01-05T03:00'));
  assert.deepEqual(lastDue({ every: 6, at: '03:00' }, at('2027-01-05T02:00')), at('2027-01-04T21:00'));
  assert.deepEqual(lastDue({ every: 168, at: '03:00', weekday: 1 }, at('2027-01-04T01:00')), at('2026-12-28T03:00'));
  assert.equal(nextDue({ every: 168, at: '03:00', weekday: 1 }, at('2027-01-04T04:00')), at('2027-01-11T03:00').getTime());
});

test('a new database login reaches .env text', () => {
  const env = 'A=1\n# PGUSER=shop\nDATABASE_URL=postgresql://shop:oldpass@127.0.0.1:5432/shop\nPGUSER=shop\nPGPASSWORD="oldpass"\nPGDATABASE=shop';
  assert.equal(replaceLogin(env, { user: 'shop', password: 'oldpass' }, { user: 'neu', password: 'newpass' }),
    'A=1\n# PGUSER=shop\nDATABASE_URL=postgresql://neu:newpass@127.0.0.1:5432/shop\nPGUSER=neu\nPGPASSWORD=newpass\nPGDATABASE=shop');
});

test('databases', async () => {
  assert.equal((await call('POST', '/databases/postgres', { name: 'bad name' })).status, 400);
  assert.equal((await call('POST', '/databases/postgres', { name: 'myapp' })).status, 200);
  const d = (await call('GET', '/databases/postgres/myapp')).data;
  assert.match(d.credentials.url, /^postgresql:\/\/myapp:\w{24}@127\.0\.0\.1:5432\/myapp$/);
  assert.ok(!calls.some((c) => JSON.stringify(c.args).includes(d.credentials.password)), 'passwords never appear in a command line');
  assert.equal((await call('GET', '/databases/postgres/legacy')).data.credentials, null);
  const q = (await call('POST', '/databases/postgres/legacy/query', { sql: 'select 1' })).data;
  assert.equal(q.rows[0][1], 'Ada, Ltd');
  assert.equal(calls.findLast((c) => c.cmd === 'psql').env.PGOPTIONS, '-c role=olduser');
  const b = await call('POST', '/databases/postgres/myapp/backup');
  assert.equal((await jobEnd(b.data.id)).status, 'success');
  assert.equal((await call('GET', '/databases/postgres/myapp')).data.backups.length, 1);
  assert.equal((await call('GET', '/databases/postgres/myapp/backups/..%2F..%2Fx')).status, 404);
  const D = '/databases/postgres/myapp', file = (await call('GET', D)).data.backups[0].file;
  const tar = await fetch(`${BASE}/api${D}/backups.tar?file=${file}`, { headers: { cookie } });
  assert.ok(Buffer.from(await tar.arrayBuffer()).includes('demo backup'));
  assert.equal((await call('GET', `${D}/backups.tar?file=../x`)).status, 404);
  assert.equal((await call('POST', `${D}/backups/delete`, { files: ['../x'] })).status, 404);
  assert.equal((await call('POST', `${D}/backups/delete`, { files: [file] })).data.deleted, 1);
  assert.equal((await call('PATCH', D, { autoBackup: true, every: 12, at: '25:00', keep: 5 })).status, 400);
  assert.equal((await call('PATCH', D, { autoBackup: true, every: '12', at: '04:30', weekday: '0', keep: '5' })).status, 200);
  assert.deepEqual((await call('GET', D)).data.schedule, { every: 12, at: '04:30', weekday: 0, keep: 5 });
  await call('PUT', '/projects/my-shop/services/backend/env', { env: d.credentials.env });
  assert.equal((await call('PUT', `${D}/login`, { user: 'myapp', password: "x'; DROP" })).status, 400);
  const changed = await call('PUT', `${D}/login`, { user: 'newuser', password: '', updateProjects: true });
  assert.deepEqual(changed.data, { updated: ['backend'], problems: [] });
  const now = (await call('GET', D)).data.credentials;
  assert.equal(now.user, 'newuser'); assert.notEqual(now.password, d.credentials.password);
  assert.equal((await call('GET', '/projects/my-shop/services/backend/env')).data.env, now.env);
});

test('deleting a project removes its files', async () => {
  assert.equal((await call('DELETE', '/projects/my-shop', { confirm: 'no' })).status, 400);
  assert.equal((await call('DELETE', '/projects/my-shop', { confirm: 'My Shop' })).status, 200);
  for (const f of ['apps/my-shop', 'etc/env/my-shop.backend.env', 'systemd/deckhand-app-my-shop.backend.service', 'nginx/sites-available/deckhand-my-shop.backend.conf']) assert.ok(!existsSync(at(f)), f);
});

test('panel updates run outside the panel process', async () => {
  const u1 = (await call('GET', '/update')).data;
  assert.deepEqual([u1.changes.length, u1.changes[0].message], [2, 'Faster deploy page']);
  assert.equal((await call('POST', '/update')).status, 200);
  assert.ok(calls.some((c) => c.cmd === 'systemd-run' && c.args.at(-1) === 'update'));
});

test('repeated wrong passwords are locked out', async () => {
  let last;
  for (let i = 0; i < 7; i++) last = await call('POST', '/login', { password: 'x' });
  assert.equal(last.status, 429);
});
