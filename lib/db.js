// PostgreSQL and MySQL/MariaDB through their own command line tools, as the local administrator account.
import { open, mkdir, readdir, stat, statfs, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { cfg } from './config.js';
import { fileURLToPath } from 'node:url';
import { run, aptInstall } from './sys.js';
import { state, save } from './store.js';
import { startJob } from './jobs.js';
import { envVars, fail, parseCsv, parseMysqlBatch, randomPassword, str, mutex } from './util.js';

const ENGINES = { postgres: 'PostgreSQL', mysql: 'MySQL' };
const PAGE = 50;
const NEW_POSTGRES = 18; // Also in bin/postgres.sh.
const POSTGRES_SCRIPT = fileURLToPath(new URL('../bin/postgres.sh', import.meta.url));
export const engineOk = (e) => (Object.hasOwn(ENGINES, e) ? e : fail('Unknown database type.', 404));

const pgId = (s) => `"${String(s).replace(/"/g, '""')}"`;
const myId = (s) => `\`${String(s).replace(/`/g, '``')}\``;
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const id = (e, s) => (e === 'postgres' ? pgId(s) : myId(s));

/** Runs SQL. For PostgreSQL, `owner` makes new objects belong to the app's own account. */
async function sql(engine, text, { db, owner, timeout = 30_000 } = {}) {
  if (engine === 'postgres') {
    const env = owner ? { PGOPTIONS: `-c role=${owner.replace(/[\\ ]/g, '\\$&')}` } : {};
    const r = await run('psql', ['-X', '-q', '--csv', '-P', 'null=NULL', '-v', 'ON_ERROR_STOP=1', '-d', db ?? 'postgres'], { user: 'postgres', cwd: '/', env, input: text, timeout });
    return { rows: parseCsv(r.out), notes: r.err.trim() };
  }
  const r = await run('mysql', ['--batch', ...(db ? [`--database=${db}`] : [])], { input: text, timeout });
  return { rows: parseMysqlBatch(r.out), notes: r.err.trim() };
}

export async function engineStatus(engine) {
  const installed = (await run('/bin/sh', ['-c', engine === 'postgres' ? 'ls /usr/lib/postgresql/*/bin/postgres' : 'command -v mysqld mariadbd'], { allowFail: true })).out.trim() !== '';
  if (!installed) return { engine, label: ENGINES[engine], installed: false, running: false };
  const units = engine === 'postgres' ? ['postgresql'] : ['mysql', 'mariadb'];
  let running = false;
  for (const u of units) running ||= (await run('systemctl', ['is-active', u], { allowFail: true })).out.trim() === 'active';
  let version = '';
  if (running && engine === 'postgres') version = await sql('postgres', 'SHOW server_version;').then((r) => r.rows[1]?.[0]?.split(' ')[0] ?? '', () => '');
  return { engine, label: ENGINES[engine], installed, running, version, upgradeTo: version && parseInt(version, 10) < NEW_POSTGRES ? NEW_POSTGRES : null };
}

/** Moves the databases of an older PostgreSQL into a current one. The script saves a copy first. */
export const upgradePostgres = () => startJob('Upgrade PostgreSQL', async (job) => {
  job.step(`Upgrading to PostgreSQL ${NEW_POSTGRES}`);
  await run('bash', [POSTGRES_SCRIPT, 'upgrade'], { onData: job.write, timeout: 60 * 60_000 });
});

export const installEngine = (engine) => startJob(`Install ${ENGINES[engine]}`, async (job) => {
  job.step(`Installing ${ENGINES[engine]}`);
  if (engine === 'postgres') await run('bash', [POSTGRES_SCRIPT, 'install'], { onData: job.write, timeout: 20 * 60_000 });
  else await aptInstall(['default-mysql-server'], job.write);
  await run('systemctl', ['enable', '--now', engine === 'postgres' ? 'postgresql' : 'mysql'], { allowFail: true });
  if (!(await engineStatus(engine)).running) fail(`${ENGINES[engine]} was installed but is not running.`);
  job.write(`\n${ENGINES[engine]} is ready.\n`);
});

export async function listDatabases(engine) {
  const q = engine === 'postgres'
    ? 'SELECT datname, pg_get_userbyid(datdba), pg_database_size(oid) FROM pg_database WHERE NOT datistemplate AND datname <> \'postgres\' ORDER BY 1;'
    : `SELECT s.schema_name, '', COALESCE(SUM(t.data_length + t.index_length), 0) FROM information_schema.schemata s LEFT JOIN information_schema.tables t ON t.table_schema = s.schema_name WHERE s.schema_name NOT IN ('mysql','sys','information_schema','performance_schema') GROUP BY s.schema_name ORDER BY 1;`;
  return (await sql(engine, q)).rows.slice(1).map(([name, owner, size]) => {
    const known = state.databases[`${engine}:${name}`];
    return { engine, name, owner: owner || known?.user || '', size: Number(size) || 0, managed: !!known?.password, autoBackup: !!known?.autoBackup, schedule: schedule(known) };
  });
}

/** Every route goes through this, so a name is only ever used if the database really exists. */
export async function findDb(engine, name) {
  return (await listDatabases(engineOk(engine))).find((d) => d.name === name) ?? fail('That database does not exist.', 404);
}

export function credentials(engine, name) {
  const c = state.databases[`${engine}:${name}`];
  if (!c?.password) return null;
  const port = engine === 'postgres' ? 5432 : 3306;
  const url = `${engine === 'postgres' ? 'postgresql' : 'mysql'}://${c.user}:${c.password}@127.0.0.1:${port}/${name}`;
  const env = engine === 'postgres'
    ? { DATABASE_URL: url, PGHOST: '127.0.0.1', PGPORT: port, PGUSER: c.user, PGPASSWORD: c.password, PGDATABASE: name, PGSSLMODE: 'disable' }
    : { DATABASE_URL: url, DB_HOST: '127.0.0.1', DB_PORT: port, DB_USER: c.user, DB_PASSWORD: c.password, DB_NAME: name };
  return { host: '127.0.0.1', port, user: c.user, password: c.password, database: name, url, env: Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') };
}

export async function createDatabase(engine, rawName) {
  const name = str(rawName).toLowerCase();
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(name)) fail('Use lowercase letters, numbers and underscores, starting with a letter (31 characters at most).');
  if (['postgres', 'mysql', 'sys', 'root', 'template0', 'template1', 'information_schema', 'performance_schema'].includes(name) || name.startsWith('pg_')) fail('That name is reserved. Choose another.');
  if ((await listDatabases(engine)).some((d) => d.name === name)) fail('A database with that name already exists.');
  const password = randomPassword();
  if (engine === 'postgres') {
    await sql(engine, `CREATE ROLE ${pgId(name)} LOGIN PASSWORD ${lit(password)};`);
    try { await sql(engine, `CREATE DATABASE ${pgId(name)} OWNER ${pgId(name)};\nREVOKE CONNECT ON DATABASE ${pgId(name)} FROM PUBLIC;`); }
    catch (e) { await sql(engine, `DROP ROLE IF EXISTS ${pgId(name)};`).catch(() => {}); throw e; }
  } else {
    const hosts = ['localhost', '127.0.0.1'];
    await sql(engine, hosts.map((h) => `CREATE USER ${lit(name)}@${lit(h)} IDENTIFIED BY ${lit(password)};`).join('\n'));
    await sql(engine, `CREATE DATABASE ${myId(name)} CHARACTER SET utf8mb4;\n${hosts.map((h) => `GRANT ALL PRIVILEGES ON ${myId(name.replace(/_/g, '\\_'))}.* TO ${lit(name)}@${lit(h)};`).join('\n')}`);
  }
  state.databases[`${engine}:${name}`] = { user: name, password, autoBackup: true, ...DEFAULTS, lastAuto: Date.now() };
  save();
  return name;
}

/** Services whose environment holds this database's current login. */
export function usersOf(d) {
  const c = state.databases[`${d.engine}:${d.name}`];
  if (!c?.password) return [];
  return state.projects.flatMap((p) => p.services.filter((s) => s.env.includes(c.password)).map((s) => ({ p, s })));
}

/** Puts the new login into .env text, both in connection addresses and in separate lines. */
export function replaceLogin(env, from, to) {
  return env.split('\n').map((line) => {
    const at = line.indexOf('=');
    if (at < 0 || line.trim().startsWith('#')) return line;
    const key = line.slice(0, at).trim(), value = Object.values(envVars(line))[0] ?? '';
    if (value === from.password) return `${key}=${to.password}`;
    if (value === from.user && /USER/i.test(key)) return `${key}=${to.user}`;
    return line.replaceAll(`//${from.user}:${from.password}@`, `//${to.user}:${to.password}@`);
  }).join('\n');
}

export async function changeLogin(d, body) {
  const key = `${d.engine}:${d.name}`, known = state.databases[key];
  const from = { user: known?.password ? known.user : d.owner, password: known?.password };
  if (!from.user || ['postgres', 'root'].includes(from.user)) fail('Deckhand does not know which login this database uses, so it cannot change it.');
  const to = { user: str(body.user) || from.user, password: str(body.password) || randomPassword() };
  if (!/^[A-Za-z0-9_.~-]{12,100}$/.test(to.password)) fail('Use at least 12 characters for the password: letters, numbers and . _ ~ - only, so it works in every connection address.');
  const pg = d.engine === 'postgres';
  if (to.user !== from.user) {
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(to.user) || to.user.startsWith('pg_') || ['postgres', 'root', 'mysql', 'public', 'none'].includes(to.user)) fail('Use lowercase letters, numbers and underscores for the user name, starting with a letter.');
    const taken = await sql(d.engine, pg ? `SELECT 1 FROM pg_roles WHERE rolname = ${lit(to.user)};` : `SELECT 1 FROM mysql.user WHERE user = ${lit(to.user)};`);
    if (taken.rows.length > 1) fail('That user name is already taken.');
  }
  const users = usersOf(d);
  if (pg) {
    await sql(d.engine, `BEGIN;\n${to.user !== from.user ? `ALTER ROLE ${pgId(from.user)} RENAME TO ${pgId(to.user)};\n` : ''}ALTER ROLE ${pgId(to.user)} LOGIN PASSWORD ${lit(to.password)};\nCOMMIT;`);
  } else {
    const hosts = ['localhost', '127.0.0.1'];
    await sql(d.engine, `${to.user !== from.user ? `RENAME USER ${hosts.map((h) => `${lit(from.user)}@${lit(h)} TO ${lit(to.user)}@${lit(h)}`).join(', ')};\n` : ''}${hosts.map((h) => `ALTER USER ${lit(to.user)}@${lit(h)} IDENTIFIED BY ${lit(to.password)};`).join('\n')}`);
  }
  // Two databases can share one login, so every record of it follows.
  for (const [k, c] of Object.entries(state.databases)) if (k === key || (k.startsWith(`${d.engine}:`) && c.password && c.user === from.user)) Object.assign(c, to);
  state.databases[key] = { ...state.databases[key], ...to };
  if (body.updateProjects && from.password) for (const { s } of users) s.env = replaceLogin(s.env, from, to);
  save();
  return body.updateProjects ? users : [];
}

export async function dropDatabase(d) {
  await backup(d, 'before-delete');
  const known = state.databases[`${d.engine}:${d.name}`];
  if (d.engine === 'postgres') {
    await sql(d.engine, `DROP DATABASE ${pgId(d.name)} WITH (FORCE);`);
    if (known?.password) await sql(d.engine, `DROP ROLE IF EXISTS ${pgId(known.user)};`).catch(() => {});
  } else {
    await sql(d.engine, `DROP DATABASE ${myId(d.name)};`);
    if (known?.password) await sql(d.engine, ['localhost', '127.0.0.1'].map((h) => `DROP USER IF EXISTS ${lit(known.user)}@${lit(h)};`).join('\n'));
  }
  delete state.databases[`${d.engine}:${d.name}`];
  save();
}

// ---------- tables ----------

export async function listTables(d) {
  const q = d.engine === 'postgres'
    ? `SELECT n.nspname, c.relname, GREATEST(c.reltuples, 0)::bigint, pg_total_relation_size(c.oid) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%' ORDER BY 1, 2;`
    : `SELECT '', table_name, COALESCE(table_rows, 0), COALESCE(data_length + index_length, 0) FROM information_schema.tables WHERE table_schema = ${lit(d.name)} AND table_type = 'BASE TABLE' ORDER BY 2;`;
  return (await sql(d.engine, q, { db: d.name })).rows.slice(1).map(([schema, name, rows, size]) => ({ schema, name, rows: Number(rows), size: Number(size) }));
}

async function findTable(d, schema, table) {
  return (await listTables(d)).find((t) => t.name === table && t.schema === schema) ?? fail('That table does not exist.', 404);
}
const tableRef = (d, t) => (t.schema ? `${id(d.engine, t.schema)}.` : '') + id(d.engine, t.name);

export async function tableRows(d, schema, table, page) {
  const t = await findTable(d, schema, table);
  const columns = (await sql(d.engine, `SELECT column_name, ${d.engine === 'postgres' ? 'data_type' : 'column_type'}, is_nullable, column_default FROM information_schema.columns WHERE table_name = ${lit(t.name)} AND table_schema = ${lit(t.schema || d.name)} ORDER BY ordinal_position;`, { db: d.name })).rows.slice(1)
    .map(([name, type, nullable, def]) => ({ name, type, nullable: nullable === 'YES', default: def === 'NULL' ? '' : def }));
  const rows = (await sql(d.engine, `SELECT * FROM ${tableRef(d, t)} LIMIT ${PAGE + 1} OFFSET ${Math.max(0, Math.trunc(page) || 0) * PAGE};`, { db: d.name })).rows.slice(1);
  return { columns, rows: rows.slice(0, PAGE), more: rows.length > PAGE };
}

export const COLUMN_TYPES = {
  postgres: ['bigserial', 'uuid', 'text', 'varchar(255)', 'integer', 'bigint', 'numeric(12,2)', 'boolean', 'date', 'timestamptz', 'jsonb'],
  mysql: ['bigint auto_increment', 'varchar(255)', 'text', 'int', 'bigint', 'decimal(12,2)', 'boolean', 'date', 'datetime', 'json'],
};

export function createTableSql(engine, { name, columns }) {
  const ok = (n) => /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(n);
  if (!ok(str(name))) fail('Table names use letters, numbers and underscores.');
  if (!Array.isArray(columns) || !columns.length) fail('Add at least one column.');
  const keys = [];
  const lines = columns.map((c) => {
    const col = str(c.name);
    if (!ok(col)) fail(`"${col}" is not a valid column name.`);
    if (!COLUMN_TYPES[engine].includes(c.type)) fail(`Choose a type for "${col}".`);
    if (c.primary) keys.push(id(engine, col));
    return `  ${id(engine, col)} ${c.type}${c.required || c.primary ? ' NOT NULL' : ''}${c.unique && !c.primary ? ' UNIQUE' : ''}`;
  });
  if (keys.length) lines.push(`  PRIMARY KEY (${keys.join(', ')})`);
  return `CREATE TABLE ${id(engine, str(name))} (\n${lines.join(',\n')}\n);`;
}

const ownerOpts = (d) => ({ db: d.name, owner: d.engine === 'postgres' ? d.owner : undefined });
export const createTable = (d, spec) => sql(d.engine, createTableSql(d.engine, spec), ownerOpts(d));
export async function dropTable(d, schema, table) {
  await sql(d.engine, `DROP TABLE ${tableRef(d, await findTable(d, schema, table))};`, ownerOpts(d));
}
export async function query(d, text) {
  if (!str(text)) fail('Type a query first.');
  // A backslash command would be run by the psql program itself rather than by the database.
  if (/^\s*\\/m.test(text)) fail('Only SQL works here, not backslash commands.');
  const r = await sql(d.engine, `${text.trim()}\n`, { ...ownerOpts(d), timeout: 60_000 });
  return { columns: r.rows[0] ?? [], rows: r.rows.slice(1, 501), total: Math.max(0, r.rows.length - 1), notes: r.notes };
}

// ---------- backups ----------

const backupLock = mutex();
function backupDir(d) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(d.name)) fail('This database name cannot be used for backups.');
  return join(cfg.backupDir, d.engine, d.name);
}
const stamp = () => { const t = new Date(); const z = (n) => String(n).padStart(2, '0'); return `${t.getFullYear()}-${z(t.getMonth() + 1)}-${z(t.getDate())}_${z(t.getHours())}${z(t.getMinutes())}${z(t.getSeconds())}`; };

export const backup = (d, label = 'manual') => backupLock(async () => {
  const dir = backupDir(d);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = `${d.name}-${stamp()}-${label}.${d.engine === 'postgres' ? 'dump' : 'sql'}`;
  const fh = await open(join(dir, file), 'wx', 0o600);
  try {
    if (d.engine === 'postgres') await run('pg_dump', ['-Fc', '-d', d.name], { user: 'postgres', cwd: '/', stdoutFd: fh.fd, timeout: 0 });
    else await run('mysqldump', ['--single-transaction', '--routines', '--no-tablespaces', d.name], { stdoutFd: fh.fd, timeout: 0 });
  } catch (e) { await rm(join(dir, file), { force: true }); throw e; } finally { await fh.close(); }
  // Only automatic backups are cleaned up. Manual and safety backups stay until someone deletes them.
  const auto = (await readdir(dir)).filter((f) => /-(auto|daily)\.\w+$/.test(f)).sort().reverse();
  for (const f of auto.slice(schedule(state.databases[`${d.engine}:${d.name}`]).keep)) await rm(join(dir, f), { force: true });
  return file;
});

export async function listBackups(d) {
  const dir = backupDir(d);
  if (!existsSync(dir)) return [];
  const files = (await readdir(dir)).filter((f) => /\.(dump|sql)$/.test(f));
  const all = await Promise.all(files.map(async (f) => { const s = await stat(join(dir, f)); return { file: f, size: s.size, time: s.mtimeMs }; }));
  return all.sort((a, b) => b.time - a.time);
}
export async function backupRoom() {
  const s = await statfs(existsSync(cfg.backupDir) ? cfg.backupDir : '.');
  return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
}
async function chosen(d, files) {
  const have = new Set((await listBackups(d)).map((b) => b.file));
  if (!Array.isArray(files) || !files.length) fail('Choose at least one backup.');
  if (!files.every((f) => have.has(f))) fail('One of those backups no longer exists. Reload the page.', 404);
  return { dir: backupDir(d), files: [...new Set(files)] };
}
export async function deleteBackups(d, list) {
  const { dir, files } = await chosen(d, list);
  for (const f of files) await rm(join(dir, f), { force: true });
  return { deleted: files.length };
}
export const backupFiles = chosen;
export async function backupPath(d, file) {
  if (!(await listBackups(d)).some((b) => b.file === file)) fail('That backup does not exist.', 404);
  return join(backupDir(d), file);
}

export async function restore(d, file) {
  const path = await backupPath(d, file);
  return startJob(`Restore ${d.name}`, async (job) => {
    job.step('Saving the current data first');
    job.write(`${await backup(d, 'before-restore')}\n`);
    job.step(`Restoring ${file}`);
    const fh = await open(path, 'r');
    try {
      const opts = { stdinFd: fh.fd, onData: job.write, timeout: 0 };
      if (d.engine === 'postgres') await run('pg_restore', ['--clean', '--if-exists', '--single-transaction', '-d', d.name], { ...opts, user: 'postgres', cwd: '/' });
      else await run('mysql', [`--database=${d.name}`], opts);
    } finally { await fh.close(); }
    job.write('\nRestored. Restart the apps that use this database.\n');
  });
}

const DEFAULTS = { every: 24, at: '03:00', weekday: 0, keep: 14 };
function schedule(c) { return { every: c?.every ?? DEFAULTS.every, at: c?.at ?? DEFAULTS.at, weekday: c?.weekday ?? DEFAULTS.weekday, keep: c?.keep ?? DEFAULTS.keep }; }

export function setSchedule(d, b) {
  const key = `${d.engine}:${d.name}`;
  const next = { autoBackup: !!b.autoBackup, every: Number(b.every), at: str(b.at), weekday: Number(b.weekday ?? 0), keep: Number(b.keep) };
  if (![6, 12, 24, 168].includes(next.every)) fail('Choose how often to back up.');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(next.at)) fail('Choose a time.');
  if (!Number.isInteger(next.weekday) || next.weekday < 0 || next.weekday > 6) fail('Choose a day.');
  if (!Number.isInteger(next.keep) || next.keep < 1 || next.keep > 365) fail('Keep between 1 and 365 backups.');
  // Start counting now, so saving the settings does not itself start a backup.
  state.databases[key] = { ...state.databases[key], ...next, lastAuto: Date.now(), backupError: '' };
  save();
}

/** The most recent moment a backup was due, in server time. */
export function lastDue(c, now = new Date()) {
  const { every, at, weekday } = schedule(c);
  const [h, m] = at.split(':').map(Number);
  const due = new Date(now); due.setHours(h, m, 0, 0);
  if (every === 168) { due.setDate(due.getDate() - ((due.getDay() - weekday + 7) % 7)); if (due > now) due.setDate(due.getDate() - 7); return due; }
  if (due > now) due.setDate(due.getDate() - 1);
  while (every < 24 && due.getTime() + every * 3_600_000 <= now.getTime()) due.setTime(due.getTime() + every * 3_600_000);
  return due;
}
export function nextDue(c, now = new Date()) {
  const due = lastDue(c, now), { every } = schedule(c);
  if (every < 24) due.setTime(due.getTime() + every * 3_600_000); else due.setDate(due.getDate() + every / 24);
  return due.getTime();
}

/** Called every minute. */
let backingUp = false;
export async function scheduledBackups() {
  if (backingUp) return;
  backingUp = true;
  try {
    for (const [key, c] of Object.entries(state.databases)) {
      if (!c.autoBackup) continue;
      if (!c.lastAuto) { c.lastAuto = Date.now(); save(); continue; }
      if (lastDue(c).getTime() <= c.lastAuto) continue;
      c.lastAuto = Date.now();
      const at = key.indexOf(':');
      try { await backup({ engine: key.slice(0, at), name: key.slice(at + 1) }, 'auto'); c.backupError = ''; }
      catch (e) { c.backupError = e.message; console.error(`Backup of ${key} failed: ${e.message}`); }
      save();
    }
  } finally { backingUp = false; }
}
