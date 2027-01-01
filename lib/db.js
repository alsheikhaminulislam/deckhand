// PostgreSQL and MySQL/MariaDB through their own command line tools, as the local administrator account.
import { open, mkdir, readdir, rename, stat, statfs, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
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
/** Any text as an SQL value. MySQL also gives the backslash a meaning. */
const value = (e, v) => {
  if (v === null) return 'NULL';
  const s = String(v);
  if (s.includes('\0')) fail('That value contains a character databases cannot store.');
  return lit(e === 'mysql' ? s.replace(/\\/g, '\\\\') : s);
};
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
  if (!from.user || ['postgres', 'root'].includes(from.user)) fail('DeckPanel does not know which login this database uses, so it cannot change it.');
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

/** Columns as { name, type, nullable, default, pk, auto: '' | 'auto' | 'fixed' }. "fixed" ones can never be typed in. */
async function columnsOf(d, t) {
  if (d.engine === 'postgres') {
    const q = `SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, COALESCE(pg_get_expr(f.adbin, f.adrelid), ''), COALESCE(i.indisprimary, false),
  CASE WHEN a.attidentity = 'a' OR a.attgenerated <> '' THEN 'fixed' WHEN a.attidentity = 'd' OR pg_get_expr(f.adbin, f.adrelid) LIKE 'nextval(%' THEN 'auto' ELSE '' END
  FROM pg_attribute a LEFT JOIN pg_attrdef f ON f.adrelid = a.attrelid AND f.adnum = a.attnum LEFT JOIN pg_index i ON i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)
  WHERE a.attrelid = ${lit(tableRef(d, t))}::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum;`;
    return (await sql(d.engine, q, { db: d.name })).rows.slice(1).map(([name, type, req, def, pk, auto]) => ({ name, type, nullable: req !== 't', default: def, pk: pk === 't', auto }));
  }
  const q = `SELECT column_name, column_type, is_nullable, column_default, column_key, extra, COALESCE(collation_name, ''), column_comment, VERSION() FROM information_schema.columns WHERE table_name = ${lit(t.name)} AND table_schema = ${lit(d.name)} ORDER BY ordinal_position;`;
  return (await sql(d.engine, q, { db: d.name })).rows.slice(1).map(([name, type, nullable, def, key, extra, collation, comment, version]) => {
    // MySQL lists a default text without quotes; MariaDB lists it ready to use.
    const plain = def !== 'NULL' && !/mariadb/i.test(version) && !/DEFAULT_GENERATED/i.test(extra) && !/^CURRENT_TIMESTAMP/i.test(def) && !/^-?\d+(\.\d+)?$/.test(def) && !/^b'/.test(def);
    return { name, type, nullable: nullable === 'YES', default: def === 'NULL' ? '' : plain ? value('mysql', def) : def, pk: key === 'PRI', extra, collation, comment,
      auto: /(VIRTUAL|STORED|PERSISTENT) ?GENERATED|(VIRTUAL|STORED)$/i.test(extra) ? 'fixed' : /auto_increment/i.test(extra) ? 'auto' : '' };
  });
}

const asText = (d, c) => {
  const n = id(d.engine, c.name);
  if (d.engine === 'postgres') return `${n}::text`;
  return /blob|binary/i.test(c.type) ? `HEX(${n})` : /^bit/i.test(c.type) ? `CAST(${n}+0 AS CHAR)` : `CAST(${n} AS CHAR)`;
};

/** One page of a table. Values arrive as JSON, so an empty cell (null) differs from the word NULL. */
export async function tableRows(d, schema, table, page, find) {
  const t = await findTable(d, schema, table), pg = d.engine === 'postgres';
  const columns = await columnsOf(d, t), keys = columns.filter((c) => c.pk);
  if (!columns.length) return { columns, rows: [], rowIds: [], more: false, editable: false };
  const parts = columns.map((c) => asText(d, c));
  // Without a primary key PostgreSQL can still point at a row by its position.
  const byPlace = pg && !keys.length;
  const list = [...parts, ...(byPlace ? ['ctid::text'] : [])].join(', ');
  const text = str(find?.text);
  const where = text && columns.filter((c) => !find.column || c.name === find.column)
    .map((c) => `${asText(d, c)} ${pg ? 'ILIKE' : 'LIKE'} ${value(d.engine, `%${text.replace(/[\\%_]/g, '\\$&')}%`)}`).join(' OR ');
  const order = keys.length ? ` ORDER BY ${keys.map((c) => id(d.engine, c.name)).join(', ')}` : '';
  const at = Math.max(0, Math.trunc(page) || 0) * PAGE;
  const q = `SELECT ${pg ? `to_json(ARRAY[${list}])` : `JSON_ARRAY(${list})`} AS j FROM ${tableRef(d, t)}${where ? ` WHERE ${where}` : text ? ' WHERE 1 = 0' : ''}${order} LIMIT ${PAGE + 1} OFFSET ${at};`;
  const all = (await sql(d.engine, q, { db: d.name })).rows.slice(1).map((r) => JSON.parse(r[0]));
  const rows = all.slice(0, PAGE);
  const rowIds = rows.map((r) => (byPlace ? { ctid: r.at(-1) } : Object.fromEntries(columns.flatMap((c, i) => (c.pk ? [[c.name, r[i]]] : [])))));
  return { columns, rows: byPlace ? rows.map((r) => r.slice(0, -1)) : rows, rowIds, more: all.length > PAGE, editable: byPlace || keys.length > 0 };
}

function rowValues(d, columns, values) {
  return Object.entries(values && typeof values === 'object' ? values : {}).map(([name, v]) => {
    const c = columns.find((x) => x.name === name) ?? fail(`There is no column called "${name}".`);
    if (c.auto === 'fixed') fail(`"${name}" is filled in by the database and cannot be typed in.`);
    if (v !== null && typeof v !== 'string') fail('That value is not valid.');
    const text = value(d.engine, v);
    return [id(d.engine, name), v !== null && /blob|binary/i.test(c.type) && d.engine === 'mysql' ? `UNHEX(${text})` : v !== null && d.engine === 'mysql' && /^bit/i.test(c.type) ? `CAST(${text} AS UNSIGNED)` : text];
  });
}
function rowWhere(d, columns, rowId) {
  const keys = columns.filter((c) => c.pk);
  if (!keys.length) {
    if (d.engine === 'postgres' && /^\(\d+,\d+\)$/.test(rowId?.ctid)) return `ctid = ${lit(rowId.ctid)}::tid`;
    fail('This table has no primary key, so a single row cannot be picked out. Use Run SQL instead.');
  }
  return keys.map((c) => (typeof rowId?.[c.name] === 'string' ? `${id(d.engine, c.name)} = ${value(d.engine, rowId[c.name])}` : fail('That row could not be identified. Reload the page.'))).join(' AND ');
}
/** Runs a change that must hit exactly one row. Otherwise it is undone. */
async function changeOne(d, statement) {
  const gone = 'That row no longer exists or was changed meanwhile. Reload the page.';
  if (d.engine === 'postgres') {
    const r = await sql(d.engine, `WITH x AS (${statement} RETURNING 1) SELECT count(*) AS n FROM x;`, ownerOpts(d));
    if (r.rows[1]?.[0] !== '1') fail(gone, 409);
  } else await sql(d.engine, `${statement} LIMIT 1;`, ownerOpts(d));
}
export async function insertRow(d, b) {
  const t = await findTable(d, str(b.schema), str(b.table)), v = rowValues(d, await columnsOf(d, t), b.values);
  const empty = d.engine === 'postgres' ? 'DEFAULT VALUES' : '() VALUES ()';
  await sql(d.engine, `INSERT INTO ${tableRef(d, t)} ${v.length ? `(${v.map((x) => x[0]).join(', ')}) VALUES (${v.map((x) => x[1]).join(', ')})` : empty};`, ownerOpts(d));
}
export async function updateRow(d, b) {
  const t = await findTable(d, str(b.schema), str(b.table)), cols = await columnsOf(d, t), v = rowValues(d, cols, b.values);
  if (!v.length) fail('Nothing was changed.');
  await changeOne(d, `UPDATE ${tableRef(d, t)} SET ${v.map((x) => x.join(' = ')).join(', ')} WHERE ${rowWhere(d, cols, b.rowId)}`);
}
export async function deleteRow(d, b) {
  const t = await findTable(d, str(b.schema), str(b.table));
  await changeOne(d, `DELETE FROM ${tableRef(d, t)} WHERE ${rowWhere(d, await columnsOf(d, t), b.rowId)}`);
}

const columnName = (v) => (/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(str(v)) ? str(v) : fail('Column names use letters, numbers and underscores.'));
function columnType(v) {
  const s = str(v);
  return s && /^[A-Za-z"][\w \t(),.'"[\]-]*$/.test(s) ? s : fail('That is not a valid column type.');
}
/** A default is SQL, for example now() or 'new'. */
function columnDefault(v) {
  const s = str(v);
  if (/[;\\\r\n\0]/.test(s)) fail('A default value is one SQL value, for example 0, now() or \'new\'.');
  return s;
}
export async function addColumn(d, b) {
  const t = await findTable(d, str(b.schema), str(b.table)), def = columnDefault(b.default);
  await sql(d.engine, `ALTER TABLE ${tableRef(d, t)} ADD COLUMN ${id(d.engine, columnName(b.name))} ${columnType(b.type)}${def ? ` DEFAULT ${def}` : ''}${b.required ? ' NOT NULL' : ''}${b.unique ? ' UNIQUE' : ''};`, ownerOpts(d));
}
async function oneColumn(d, b) {
  const t = await findTable(d, str(b.schema), str(b.table));
  return { t, c: (await columnsOf(d, t)).find((x) => x.name === b.column) ?? fail('That column does not exist.', 404) };
}
export async function changeColumn(d, b) {
  const { t, c } = await oneColumn(d, b), table = tableRef(d, t), col = id(d.engine, c.name);
  const next = { name: columnName(b.name), type: columnType(b.type), nullable: !b.required, default: columnDefault(b.default) };
  const changed = (k) => next[k] !== c[k], steps = [];
  if (c.auto && (changed('default') || (c.auto === 'fixed' && (changed('type') || changed('nullable'))))) fail('The database fills in this column itself. Only its name can be changed here.');
  if (d.engine === 'postgres') {
    const moveDefault = changed('type') && c.default && !c.auto;
    if (moveDefault) steps.push(`ALTER COLUMN ${col} DROP DEFAULT`);
    if (changed('type')) steps.push(`ALTER COLUMN ${col} TYPE ${next.type} USING ${col}::${next.type}`);
    if (next.default && (moveDefault || changed('default'))) steps.push(`ALTER COLUMN ${col} SET DEFAULT ${next.default}`);
    else if (changed('default') && !moveDefault) steps.push(`ALTER COLUMN ${col} DROP DEFAULT`);
    if (changed('nullable')) steps.push(`ALTER COLUMN ${col} ${next.nullable ? 'DROP' : 'SET'} NOT NULL`);
  } else if (changed('type') || changed('nullable') || changed('default')) {
    const update = /on update (current_timestamp(\(\d*\))?)/i.exec(c.extra)?.[1];
    steps.push(`MODIFY COLUMN ${col} ${next.type}${c.collation && !changed('type') ? ` COLLATE ${c.collation}` : ''} ${next.nullable ? 'NULL' : 'NOT NULL'}${next.default ? ` DEFAULT ${next.default}` : ''}${c.auto === 'auto' ? ' AUTO_INCREMENT' : ''}${update ? ` ON UPDATE ${update}` : ''}${c.comment ? ` COMMENT ${value('mysql', c.comment)}` : ''}`);
  }
  if (changed('name')) steps.push(`RENAME COLUMN ${col} TO ${id(d.engine, next.name)}`);
  if (!steps.length) fail('Nothing was changed.');
  const text = steps.map((x) => `ALTER TABLE ${table} ${x};`).join('\n');
  await sql(d.engine, d.engine === 'postgres' ? `BEGIN;\n${text}\nCOMMIT;` : text, { ...ownerOpts(d), timeout: 5 * 60_000 });
}
export async function dropColumn(d, b) {
  const { t, c } = await oneColumn(d, b);
  if (b.confirm !== c.name) fail('Type the column name exactly to delete it.');
  await sql(d.engine, `ALTER TABLE ${tableRef(d, t)} DROP COLUMN ${id(d.engine, c.name)};`, ownerOpts(d));
}

/** Every table with its column names, for suggestions while typing SQL. */
export async function schemaOf(d) {
  const q = d.engine === 'postgres'
    ? `SELECT table_schema, table_name, column_name FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY table_schema, table_name, ordinal_position;`
    : `SELECT '', table_name, column_name FROM information_schema.columns WHERE table_schema = ${lit(d.name)} ORDER BY table_name, ordinal_position;`;
  const out = new Map();
  for (const [schema, name, column] of (await sql(d.engine, q, { db: d.name })).rows.slice(1)) {
    const k = `${schema}.${name}`;
    if (!out.has(k)) out.set(k, { schema, name, columns: [] });
    out.get(k).columns.push(column);
  }
  return [...out.values()];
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

/** Saves an uploaded backup next to the others. It changes nothing until it is restored. */
export async function receiveBackup(d, req, name) {
  const pg = d.engine === 'postgres', dir = backupDir(d), { free } = await backupRoom();
  if (Number(req.headers['content-length']) > free - (500 << 20)) fail('There is not enough free disk space for this file.', 413);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.upload-${stamp()}-${Math.random().toString(36).slice(2)}`);
  let start = Buffer.alloc(0), size = 0;
  const watch = new Transform({ transform(c, _, next) {
    if (start.length < 512) start = Buffer.concat([start, c]).subarray(0, 512);
    size += c.length;
    next(size > free - (500 << 20) ? new Error('There is not enough free disk space for this file.') : null, c);
  } });
  try {
    const fh = await open(tmp, 'wx', 0o600);
    await pipeline([req, ...(/\.gz$/i.test(name) ? [createGunzip()] : []), watch, fh.createWriteStream()]);
    const dump = start.subarray(0, 5).toString('latin1') === 'PGDMP';
    if (!size) fail('That file is empty.');
    if (dump && !pg) fail('This is a PostgreSQL backup, but the database is MySQL.');
    if (!dump && start.includes(0)) fail(`This is not a ${pg ? '.dump or .sql' : '.sql'} backup file.`);
    if (!dump) await checkSqlFile(tmp, pg);
    const file = `${d.name}-${stamp()}-upload.${dump ? 'dump' : 'sql'}`;
    await rename(tmp, join(dir, file));
    return { file };
  } catch (e) {
    await rm(tmp, { force: true });
    if (/^Z_|incorrect header/.test(`${e.code} ${e.message}`)) fail('This .gz file is damaged or is not a .gz file.');
    return fail(e.message, e.status ?? 400);
  }
}

/** A backup of a whole server would switch to other databases while it runs, so it is refused. */
async function checkSqlFile(path, pg) {
  for await (const line of createInterface({ input: createReadStream(path, { encoding: 'latin1' }), crlfDelay: Infinity })) {
    if (pg ? /^\\c(onnect)?\s|^CREATE DATABASE /i.test(line) : /^\s*(\/\*!\d+\s*)?(USE\s+[`\w]|CREATE DATABASE|DROP DATABASE)/i.test(line)) fail('This file is a backup of a whole server, or it creates its own database. Export just the one database and upload that.');
  }
}

export async function restore(d, file) {
  const path = await backupPath(d, file), pg = d.engine === 'postgres', foreign = /-upload\.\w+$/.test(file);
  return startJob(`Restore ${d.name}`, async (job) => {
    job.step('Saving the current data first');
    job.write(`${await backup(d, 'before-restore')}\n`);
    job.step(`Restoring ${file}`);
    const fh = await open(path, 'r');
    try {
      const opts = { stdinFd: fh.fd, onData: job.write, timeout: 0 }, asPg = { ...opts, user: 'postgres', cwd: '/' };
      if (!pg) await run('mysql', [`--database=${d.name}`], opts);
      // A backup from another server names that server's users, so everything is given to this database's own login.
      else if (file.endsWith('.dump')) await run('pg_restore', ['--clean', '--if-exists', '--single-transaction', ...(foreign ? ['--no-owner', '--no-privileges', `--role=${d.owner}`] : []), '-d', d.name], asPg);
      else {
        const o = pgId(d.owner);
        await run('psql', ['-X', '-q', '-o', '/dev/null', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '-d', d.name, '-c', `DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public AUTHORIZATION ${o}; SET ROLE ${o};`, '-f', '-'], asPg);
      }
    } catch (e) {
      if (/role "[^"]+" does not exist|must be (able to SET ROLE|member of role)/.test(e.message)) e.message += '\n\nThe file names users of another server. Export it again with "pg_dump -Fc" (a .dump file) or with "--no-owner --no-privileges".';
      if (pg) e.message += '\n\nNothing was changed: the database is as it was.';
      throw e;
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
