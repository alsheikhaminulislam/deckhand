// Databases: tables, SQL, login details and backups.
import { h, api, enc, go, render, head, tabs, section, panel, facts, grid, detail, icon, toast, btn, field, check, form, dialog, confirmTyped, confirmClick, jobDialog, bytes, ago } from './ui.js';

const EVERY = { 6: 'Every 6 hours', 12: 'Every 12 hours', 24: 'Every day', 168: 'Every week' };

export async function databases() {
  const { engines, databases: list, backupErrors } = await api('GET', '/databases');
  const ready = engines.filter((e) => e.running);
  return [head('Databases', null, ready.length > 0 && btn([icon('plus'), 'Create a database'], () => {
    const d = dialog('Create a database', form([field('Type', 'engine', { options: ready.map((e) => [e.engine, e.label]) }), field('Name', 'name', { required: true, pattern: '[a-z][a-z0-9_]*', maxlength: 31, mono: true, placeholder: 'myproject', hint: 'Lowercase letters, numbers and underscores. A login with a strong password is made for you.' })], 'Create',
      async (x) => { const r = await api('POST', `/databases/${x.engine}`, { name: x.name }); d.close(); go(`#/db/${x.engine}/${enc(r.name)}`); }), h('p', {}), btn('Cancel', () => d.close()));
  }, 'main')),
  backupErrors.map((e) => h('div', { class: 'note bad' }, `The last automatic backup failed. ${e}`)),
  engines.map((e) => section(e.version ? `${e.label} ${e.version}` : e.label,
    e.upgradeTo && h('div', { class: 'note' }, h('p', {}, `This version is old, and newer apps may not work with it. Deckhand can move all databases to PostgreSQL ${e.upgradeTo}, with the same names and passwords.`),
      btn(`Upgrade to PostgreSQL ${e.upgradeTo}`, () => confirmClick(`Upgrade to PostgreSQL ${e.upgradeTo}?`, 'All databases are saved to a file first. Apps cannot use them for a few minutes. The old version is stopped but kept.', 'Upgrade', async () => { const job = await api('POST', '/engines/postgres/upgrade'); jobDialog(job).then(render); }), 'main')),
    e.error && h('p', { class: 'err' }, e.error),
    !e.installed ? [h('p', { class: 'mute' }, 'Not installed on this server.'), btn(`Install ${e.label}`, async () => { await jobDialog(await api('POST', `/engines/${e.engine}/install`)); render(); })]
      : !e.running ? h('p', { class: 'warn' }, 'Installed, but not running. Start it from the Server page.')
        : list.some((d) => d.engine === e.engine) ? h('div', { class: 'list' }, list.filter((d) => d.engine === e.engine).map((d) => h('a', { class: 'item', href: `#/db/${d.engine}/${enc(d.name)}` }, h('div', {}, h('strong', {}, d.name), !d.managed && h('div', { class: 'small mute' }, 'Created outside Deckhand')), h('span', { class: 'small mute' }, d.autoBackup ? `Backed up ${EVERY[d.schedule.every].toLowerCase()}` : 'No automatic backups'), h('span', { class: 'small' }, bytes(d.size)))))
          : !e.error && h('p', { class: 'mute' }, 'No databases yet.')))];
}

export async function database(engine, name, tab = 'tables', schema, table, page) {
  const path = `/databases/${enc(engine)}/${enc(name)}`, base = `#/db/${enc(engine)}/${enc(name)}`;
  const d = await api('GET', path);
  const views = { tables: () => (table ? dbRows(d, path, base, schema, table, Number(page) || 0) : dbTables(d, path, base)), query: () => dbQuery(d, path), login: () => dbLogin(d, path), backups: () => dbBackups(d, path), options: () => dbOptions(d, path) };
  return [head(d.name, `${engine === 'postgres' ? 'PostgreSQL' : 'MySQL'}, ${bytes(d.size)}`, null, [['Databases', '#/db']]),
    tabs(base, [['tables', 'Tables'], ['query', 'Run SQL'], ['login', 'Login'], ['backups', 'Backups'], ['options', 'Options']], tab), await (views[tab] ?? views.tables)()];
}

const dbTables = (d, path, base) => [h('div', { class: 'row' }, btn('Create a table', () => tableDialog(d, path), 'main')), h('br', {}),
  d.tables.length ? h('div', { class: 'list' }, d.tables.map((t) => h('a', { class: 'item', href: `${base}/tables/${enc(t.schema || '-')}/${enc(t.name)}` }, h('strong', {}, t.schema && t.schema !== 'public' ? `${t.schema}.${t.name}` : t.name), h('span', { class: 'small mute' }, `About ${t.rows} rows`), h('span', { class: 'small' }, bytes(t.size))))) : h('p', { class: 'mute' }, 'No tables yet. Many apps create their own tables the first time they are deployed.')];

async function tableDialog(d, path) {
  const types = (await api('GET', '/databases')).types[d.engine];
  const cols = h('div', { class: 'cols' });
  const addCol = (name = '', type = types[2], primary = false) => {
    const row = h('div', {}, h('input', { class: 'mono', value: name, placeholder: 'column_name', 'aria-label': 'Column name' }), h('select', { 'aria-label': 'Type' }, types.map((t) => h('option', { selected: t === type }, t))),
      ['Key', 'Required', 'Unique'].map((l, i) => h('label', {}, h('input', { type: 'checkbox', checked: i === 0 && primary }), l)), btn('Remove', () => row.remove(), 'sm'));
    cols.append(row);
  };
  addCol('id', types[0], true); addCol('name', d.engine === 'postgres' ? 'text' : 'varchar(255)');
  const dlg = dialog('Create a table', form([field('Table name', 'name', { required: true, mono: true, placeholder: 'customers' }), cols, h('div', {}, btn('Add column', () => addCol(), 'sm'))], 'Create table', async ({ name }) => {
    const columns = [...cols.children].map((r) => { const [n, k, q, u] = r.querySelectorAll('input'); return { name: n.value, type: r.querySelector('select').value, primary: k.checked, required: q.checked, unique: u.checked }; });
    await api('POST', `${path}/tables`, { name, columns }); dlg.close(); toast(`Created ${name}`); render();
  }), h('p', {}), btn('Cancel', () => dlg.close()));
  dlg.style.maxWidth = '820px';
}

async function dbRows(d, path, base, schemaArg, table, page) {
  const schema = schemaArg === '-' ? '' : schemaArg;
  const t = await api('POST', `${path}/rows`, { schema, table, page });
  const here = `${base}/tables/${enc(schemaArg)}/${enc(table)}`;
  return [section(table, t.rows.length ? grid(t.columns.map((c) => c.name), t.rows) : h('p', { class: 'mute' }, 'This table is empty.'), h('br', {}),
    h('div', { class: 'row' }, page > 0 && h('a', { class: 'btn sm', href: `${here}/${page - 1}` }, 'Previous 50'), t.more && h('a', { class: 'btn sm', href: `${here}/${page + 1}` }, 'Next 50'), h('a', { class: 'btn sm', href: `${base}/tables` }, 'All tables'))),
  section('Columns', grid(['Name', 'Type', 'Can be empty', 'Default'], t.columns.map((c) => [c.name, c.type, c.nullable ? 'yes' : 'no', c.default]))),
  section('Delete table', btn('Delete table', () => confirmTyped(`Delete ${table}?`, 'All of its rows are deleted. Make a backup first if you may need them.', table, 'Delete table', async (confirm) => { await api('POST', `${path}/drop-table`, { schema, table, confirm }); go(`${base}/tables`); }), 'danger'))];
}

function dbQuery(d, path) {
  const out = h('div', {});
  const f = form(field('SQL', 'sql', { type: 'area', mono: true, rows: 8, required: true, placeholder: 'SELECT * FROM customers LIMIT 20;', hint: 'Runs directly on this database, including changes and deletes.' }), 'Run', async (x) => {
    out.replaceChildren();
    const r = await api('POST', `${path}/query`, x);
    out.replaceChildren(r.notes && h('p', { class: 'mute' }, r.notes), r.columns.length ? grid(r.columns, r.rows) : h('p', { class: 'ok' }, 'Done.'), r.columns.length ? h('p', { class: 'small mute' }, r.total > r.rows.length ? `Showing the first ${r.rows.length} of ${r.total} rows` : `${r.total} rows`) : '');
  });
  f.style.maxWidth = 'none';
  return [f, h('br', {}), out];
}

function dbLogin(d, path) {
  const c = d.credentials;
  const change = () => {
    const f = form([
      field('User', 'user', { value: c?.user ?? d.owner, mono: true, required: true, hint: 'Lowercase letters, numbers and underscores.' }),
      field('New password', 'password', { type: 'password', mono: true, autocomplete: 'new-password', minlength: 12, hint: 'Leave empty to get a strong random one. At least 12 characters: letters, numbers and . _ ~ -' }),
      check('Show the password while I type', 'see', false),
      d.usedBy.length > 0 && check(`Also update and restart what uses it: ${d.usedBy.join(', ')}`, 'updateProjects', true),
      !d.usedBy.length && h('p', { class: 'small warn' }, 'Apps that use the old login stop working until you give them the new one.'),
    ], 'Change login', async (x) => {
      const r = await api('PUT', `${path}/login`, x);
      dlg.close(); render();
      toast(r.problems.length ? `The login changed, but these did not restart: ${r.problems.join(' ')}` : r.updated.length ? `Login changed, and ${r.updated.join(', ')} updated` : 'Login changed');
    });
    f.elements.see.addEventListener('change', () => { f.elements.password.type = f.elements.see.checked ? 'text' : 'password'; });
    const dlg = dialog('Change the login', f, h('p', {}), btn('Cancel', () => dlg.close()));
  };
  const known = d.owner && !['postgres', 'root'].includes(d.owner);
  return [c ? [h('div', { class: 'list' }, detail('User', c.user), detail('Password', c.password, true), detail('Connection address', c.url, true), detail('Host', c.host), detail('Port', String(c.port)), detail('Database', c.database)), h('br', {}),
    h('p', { class: 'mute' }, 'Only programs on this server can connect. To use this in a project, open the service\'s Environment tab and choose "Insert database login".')]
    : h('p', {}, `This database was created outside Deckhand, so its password is not known here. Your app's existing .env file has it.${known ? ' If you change the login, apps using the old one stop working until you update them.' : ''}`),
  (c || known) && btn(c ? 'Change user or password' : 'Set a new login', change)];
}

const clock = (t, offset) => new Date(t + offset * 60_000).toLocaleString([], { timeZone: 'UTC', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function dbBackups(d, path) {
  const { schedule: s, backups, room, serverTime: st } = d, total = backups.reduce((n, b) => n + b.size, 0), newest = backups[0];
  const here = -new Date().getTimezoneOffset(), local = h('span', { class: 'hint' });
  const f = form([
    check('Back up automatically', 'autoBackup', d.autoBackup),
    h('div', { class: 'three' }, field('How often', 'every', { value: String(s.every), options: Object.entries(EVERY) }), field('Day', 'weekday', { value: String(s.weekday), options: DAYS.map((x, i) => [String(i), x]) }), field('Server time', 'at', { type: 'time', value: s.at, required: true })),
    local,
    h('div', { class: 'three' }, field('Backups to keep', 'keep', { type: 'number', min: 1, max: 365, value: s.keep, required: true })),
  ], 'Save schedule', async (x) => { await api('PATCH', path, x); toast('Schedule saved'); render(); });
  const sync = () => {
    f.elements.weekday.closest('label').hidden = f.elements.every.value !== '168';
    const [hh, mm] = f.elements.at.value.split(':').map(Number);
    const mine = ((hh * 60 + mm + here - st.offset) % 1440 + 1440) % 1440;
    local.textContent = `The server's clock says ${clock(st.now, st.offset)} (${st.zone}).${here !== st.offset && Number.isFinite(mine) ? ` ${f.elements.at.value} there is ${String(Math.floor(mine / 60)).padStart(2, '0')}:${String(mine % 60).padStart(2, '0')} for you.` : ''} When there are more automatic backups than you keep, the oldest is deleted. Backups you make yourself stay until you delete them.`;
  };
  f.addEventListener('input', sync); sync();

  const boxes = backups.map((b) => h('input', { type: 'checkbox', value: b.file, 'aria-label': `Choose ${b.file}` }));
  const all = h('input', { type: 'checkbox', 'aria-label': 'Choose all' }), count = h('span', { class: 'small mute' });
  const chosen = () => boxes.filter((b) => b.checked).map((b) => b.value);
  const get = btn('Download', () => { const a = h('a', { href: `/api${path}/backups.tar?${new URLSearchParams(chosen().map((x) => ['file', x]))}`, download: '' }); document.body.append(a); a.click(); a.remove(); }, 'sm');
  const del = btn('Delete', () => { const files = chosen(); confirmClick(`Delete ${files.length} backup${files.length > 1 ? 's' : ''}?`, 'They cannot be brought back. The database itself does not change.', 'Delete', async () => { await api('POST', `${path}/backups/delete`, { files }); toast('Deleted'); render(); }); }, 'sm danger');
  const tell = () => {
    const files = new Set(chosen()), size = backups.filter((b) => files.has(b.file)).reduce((n, b) => n + b.size, 0);
    all.checked = files.size === backups.length; all.indeterminate = files.size > 0 && !all.checked;
    get.hidden = del.hidden = !files.size; count.textContent = files.size ? `${files.size} chosen, ${bytes(size)}` : 'Choose all';
  };
  all.addEventListener('change', () => { for (const b of boxes) b.checked = all.checked; tell(); });
  boxes.forEach((b) => b.addEventListener('change', tell)); tell();
  const kind = (file) => (/-(auto|daily)\./.test(file) ? 'Automatic' : /before-restore/.test(file) ? 'Saved before a restore' : /before-delete/.test(file) ? 'Saved before deleting' : 'Made by you');

  return [facts([['Backup files', String(backups.length)], ['They use', bytes(total)], ['Newest', newest ? ago(newest.time) : 'None yet'], ['Next', d.nextBackup ? clock(d.nextBackup, st.offset) : 'Off'], ['Free disk space', `${bytes(room.free)} of ${bytes(room.total)}`, 1 - room.free / room.total]]),
    section('Backup files', h('div', { class: 'row' }, btn('Back up now', async () => { await jobDialog(await api('POST', `${path}/backup`)); render(); }, 'main')), h('br', {}),
      backups.length ? h('div', { class: 'list' }, h('div', { class: 'item pick' }, all, count, h('span', {}), h('div', { class: 'row' }, get, del)),
        backups.map((b, i) => h('label', { class: 'item pick' }, boxes[i], h('div', {}, h('strong', {}, new Date(b.time).toLocaleString()), h('div', { class: 'small mute' }, `${kind(b.file)}${i === 0 ? ', newest' : ''}`)), h('div', { class: 'small' }, bytes(b.size), h('div', {}, h('code', { class: 'mute' }, b.file))),
          h('div', { class: 'row' }, h('a', { class: 'btn sm', href: `/api${path}/backups/${enc(b.file)}`, download: b.file }, 'Download'),
            btn('Restore', () => confirmTyped('Restore this backup?', `The current data in ${d.name} is replaced by this backup. A copy of the current data is saved first.`, d.name, 'Restore', async () => { const job = await api('POST', `${path}/restore`, { file: b.file }); jobDialog(job).then(render); }), 'sm'))))) : h('p', { class: 'mute' }, 'No backups yet.')),
    section('Schedule', panel(f)),
    h('p', { class: 'small mute' }, 'A backup holds this database only. Your code is safe on GitHub, but files your app saves on this server, such as uploads, are not included. Backups are on this same server, so download one now and then.')];
}

const dbOptions = (d, path) => section('Delete database', panel(h('p', {}, 'Deletes the database and its login. A last backup is saved on the server first.'),
  btn('Delete database', () => confirmTyped(`Delete ${d.name}?`, 'Apps that use it will stop working.', d.name, 'Delete database', async (confirm) => { await api('DELETE', path, { confirm }); go('#/db'); }), 'danger')));
