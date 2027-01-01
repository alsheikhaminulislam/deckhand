// Databases: tables, SQL, login details and backups.
import { h, api, enc, go, render, head, tabs, section, panel, facts, grid, detail, icon, finder, copyText, toast, btn, field, check, form, dialog, confirmTyped, confirmClick, jobDialog, bytes, ago } from './ui.js';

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
    e.upgradeTo && h('div', { class: 'note' }, h('p', {}, `This version is old, and newer apps may not work with it. DeckPanel can move all databases to PostgreSQL ${e.upgradeTo}, with the same names and passwords.`),
      btn(`Upgrade to PostgreSQL ${e.upgradeTo}`, () => confirmClick(`Upgrade to PostgreSQL ${e.upgradeTo}?`, 'All databases are saved to a file first. Apps cannot use them for a few minutes. The old version is stopped but kept.', 'Upgrade', async () => { const job = await api('POST', '/engines/postgres/upgrade'); jobDialog(job).then(render); }), 'main')),
    e.error && h('p', { class: 'err' }, e.error),
    !e.installed ? [h('p', { class: 'mute' }, 'Not installed on this server.'), btn(`Install ${e.label}`, async () => { await jobDialog(await api('POST', `/engines/${e.engine}/install`)); render(); })]
      : !e.running ? h('p', { class: 'warn' }, 'Installed, but not running. Start it from the Server page.')
        : list.some((d) => d.engine === e.engine) ? h('div', { class: 'list' }, list.filter((d) => d.engine === e.engine).map((d) => h('a', { class: 'item', href: `#/db/${d.engine}/${enc(d.name)}` }, h('div', {}, h('strong', {}, d.name), !d.managed && h('div', { class: 'small mute' }, 'Created outside DeckPanel')), h('span', { class: 'small mute' }, d.autoBackup ? `Backed up ${EVERY[d.schedule.every].toLowerCase()}` : 'No automatic backups'), h('span', { class: 'small' }, bytes(d.size)))))
          : !e.error && h('p', { class: 'mute' }, 'No databases yet.')))];
}

export async function database(engine, name, tab = 'tables', schema, table, page) {
  const path = `/databases/${enc(engine)}/${enc(name)}`, base = `#/db/${enc(engine)}/${enc(name)}`;
  const d = await api('GET', path);
  const views = { tables: () => (table ? dbRows(d, path, base, schema, table, Number(page) || 0) : dbTables(d, path, base)), query: () => dbQuery(d, path), login: () => dbLogin(d, path), backups: () => dbBackups(d, path), options: () => dbOptions(d, path) };
  return [head(d.name, `${engine === 'postgres' ? 'PostgreSQL' : 'MySQL'}, ${bytes(d.size)}`, null, [['Databases', '#/db']]),
    tabs(base, [['tables', 'Tables'], ['query', 'Run SQL'], ['login', 'Login'], ['backups', 'Backups'], ['options', 'Options']], tab), await (views[tab] ?? views.tables)()];
}

function dbTables(d, path, base) {
  const title = (t) => (t.schema && t.schema !== 'public' ? `${t.schema}.${t.name}` : t.name);
  const rows = d.tables.map((t) => [h('a', { class: 'item', href: `${base}/tables/${enc(t.schema || '-')}/${enc(t.name)}` }, h('strong', {}, title(t)), h('span', { class: 'small mute' }, `About ${t.rows} rows`), h('span', { class: 'small' }, bytes(t.size))), title(t)]);
  const { box, none } = finder('Search tables', rows);
  return [h('div', { class: 'row' }, btn([icon('plus'), 'Create a table'], () => tableDialog(d, path), 'main'), rows.length > 1 && [h('span', { class: 'push' }), box]), h('br', {}),
    rows.length ? [h('div', { class: 'list' }, rows.map((r) => r[0])), none] : h('p', { class: 'mute' }, 'No tables yet. Many apps create their own tables the first time they are deployed.')];
}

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

const nameOf = (d, n) => (/^[a-z_][a-z0-9_]*$/.test(n) ? n : d.engine === 'postgres' ? `"${n.replace(/"/g, '""')}"` : `\`${n.replace(/`/g, '``')}\``);
const tableName = (d, t) => (t.schema && t.schema !== 'public' ? `${nameOf(d, t.schema)}.` : '') + nameOf(d, t.name);

/** Ready-made SQL for one table: [button text, SQL]. Nothing runs until Run is pressed. */
function ideas(d, t) {
  const T = tableName(d, t), all = t.columns.map((c) => c.name ?? c), N = (c) => nameOf(d, c), id = all.find((c) => c === 'id') ?? all[0];
  if (!id) return [];
  const date = all.find((c) => /_at$|date|time/i.test(c)), other = all.find((c) => c !== id && /name|title|status|email/i.test(c)) ?? all.find((c) => c !== id) ?? id;
  return [['First rows', `SELECT * FROM ${T} LIMIT 20;`], ['Count', `SELECT count(*) FROM ${T};`], ['Newest', `SELECT * FROM ${T} ORDER BY ${N(date ?? id)} DESC LIMIT 20;`],
    ['Search', `SELECT * FROM ${T} WHERE ${N(other)} LIKE '%text%' LIMIT 50;`], ['Group', `SELECT ${N(other)}, count(*) FROM ${T} GROUP BY ${N(other)} ORDER BY count(*) DESC LIMIT 20;`],
    ['Add a row', `INSERT INTO ${T} (${N(other)}) VALUES ('value');`], ['Change a row', `UPDATE ${T} SET ${N(other)} = 'new value' WHERE ${N(id)} = 1;`], ['Delete a row', `DELETE FROM ${T} WHERE ${N(id)} = 1;`]];
}
let draft = '';
const chip = (label, fn, title) => h('button', { type: 'button', title, onclick: fn }, label);

async function dbRows(d, path, base, schemaArg, table, page) {
  const schema = schemaArg === '-' ? '' : schemaArg, at = { schema, table }, here = `${base}/tables/${enc(schemaArg)}/${enc(table)}`;
  const find = finds.get(here) ?? { column: '', text: '' };
  const t = await api('POST', `${path}/rows`, { ...at, page, find });
  const send = async (what, body, msg, dlg) => { await api('POST', `${path}/${what}`, { ...at, ...body }); dlg?.close(); toast(msg); render(); };

  const columns = t.columns.map((c) => {
    const el = h('tr', {}, h('td', {}, h('strong', {}, c.name), c.pk && h('span', { class: 'small mute' }, '  key')), h('td', {}, h('code', {}, c.type)), h('td', {}, c.nullable ? 'yes' : 'no'), h('td', { class: 'cell', title: c.default }, c.auto ? 'Filled in by the database' : c.default),
      h('td', { class: 'act' }, h('div', { class: 'row' }, btn('Edit', () => columnDialog(d, c, send), 'sm'), btn('Delete', () => confirmTyped(`Delete the column ${c.name}?`, 'Everything stored in this column is deleted. Apps that use it may stop working.', c.name, 'Delete column', (confirm) => send('column-delete', { column: c.name, confirm }, 'Column deleted')), 'sm danger'))));
    return [el, `${c.name} ${c.type}`];
  });
  const { box, none } = finder('Search columns', columns);

  const edit = (i) => rowDialog(t, i, send);
  const data = h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, t.editable && h('th', {}, ''), t.columns.map((c) => h('th', {}, c.name)))),
    h('tbody', {}, t.rows.map((r, i) => h('tr', { class: t.editable && 'editrow', ondblclick: t.editable && (() => edit(i)) }, t.editable && h('td', { class: 'act' }, btn('Edit', () => edit(i), 'sm')),
      r.map((v) => h('td', { class: 'cell', title: v ?? 'Empty' }, v === null ? h('span', { class: 'null' }, 'empty') : v.length > 300 ? `${v.slice(0, 300)}…` : v)))))));
  const search = h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); finds.set(here, { column: pick.value, text: text.value }); if (page) go(here); else render(); } });
  const pick = h('select', { 'aria-label': 'Column to search' }, h('option', { value: '' }, 'All columns'), t.columns.map((c) => h('option', { value: c.name, selected: c.name === find.column }, c.name)));
  const text = h('input', { type: 'search', value: find.text, placeholder: 'Search the rows', 'aria-label': 'Search the rows', class: 'find' });
  pick.style.width = 'auto';
  search.append(pick, text, h('button', { class: 'btn' }, 'Search'));
  if (find.text) search.append(btn('Show all', () => { finds.delete(here); if (page) go(here); else render(); }));

  return [h('div', { class: 'row wide' }, h('h2', {}, h('a', { href: `${base}/tables` }, 'Tables'), ' / ', table)),
    section('Columns', h('div', { class: 'row' }, btn([icon('plus'), 'Add a column'], () => columnDialog(d, null, send)), h('span', { class: 'push' }), box), h('br', {}),
      h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['Name', 'Type', 'Can be empty', 'Default', ''].map((x) => h('th', {}, x)))), h('tbody', {}, columns.map((c) => c[0])))), none),
    section('Rows', h('div', { class: 'row' }, btn([icon('plus'), 'Add a row'], () => rowDialog(t, null, send), 'main'), h('span', { class: 'push' }), search), h('br', {}),
      !t.editable && t.rows.length > 0 && h('p', { class: 'small mute' }, 'This table has no primary key, so its rows can only be changed with Run SQL.'),
      t.rows.length ? data : h('p', { class: 'mute' }, find.text ? 'No rows match your search.' : 'This table is empty.'), (page > 0 || t.more) && [h('br', {}),
      h('div', { class: 'row' }, page > 0 && h('a', { class: 'btn sm', href: `${here}/${page - 1}` }, 'Previous 50'), h('span', { class: 'small mute' }, `Rows ${page * 50 + 1} to ${page * 50 + t.rows.length}`), t.more && h('a', { class: 'btn sm', href: `${here}/${page + 1}` }, 'Next 50'))]),
    section('SQL for this table', h('p', { class: 'mute' }, 'Opens in Run SQL, where you can change it before you run it.'),
      h('div', { class: 'chips' }, ideas(d, { schema, name: table, columns: t.columns }).map(([label, sql]) => chip(label, () => { draft = sql; go(`${base}/query`); }, sql)))),
    section('Delete table', btn('Delete table', () => confirmTyped(`Delete ${table}?`, 'All of its rows are deleted. Make a backup first if you may need them.', table, 'Delete table', async (confirm) => { await api('POST', `${path}/drop-table`, { ...at, confirm }); go(`${base}/tables`); }), 'danger'))];
}
const finds = new Map();

/** Add a row (i is null) or change one. Every field can hold a value, be empty (NULL) or use its default. */
function rowDialog(t, i, send) {
  const old = i === null ? null : t.rows[i];
  const fields = t.columns.map((c, n) => {
    if (c.auto === 'fixed') return null;
    const was = old?.[n], bool = /^(boolean|bool)$/i.test(c.type), long = /text|json|xml|char/i.test(c.type) && ((was?.length ?? 0) > 60 || /json/i.test(c.type));
    const input = bool ? h('select', {}, ['true', 'false'].map((x) => h('option', { selected: x === was }, x))) : long ? h('textarea', { rows: 3, value: was ?? '', spellcheck: 'false' }) : h('input', { value: was ?? '', autocomplete: 'off', spellcheck: 'false' });
    input.setAttribute('aria-label', c.name);
    const modes = [['value', 'This value'], c.nullable && ['null', 'Empty'], !old && (c.default || c.auto) && ['default', c.auto ? 'Automatic' : 'Default']].filter(Boolean);
    const mode = h('select', { 'aria-label': `How to fill ${c.name}` }, modes.map(([v, l]) => h('option', { value: v }, l)));
    mode.value = old ? (was === null ? 'null' : 'value') : modes.at(-1)[0] === 'default' ? 'default' : c.nullable ? 'null' : 'value';
    input.addEventListener('input', () => { mode.value = 'value'; });
    mode.addEventListener('change', () => { if (mode.value === 'value') input.focus(); });
    const now = () => (mode.value === 'null' ? null : input.value);
    return { c, el: h('div', { class: 'f' }, h('div', { class: 'small' }, h('strong', {}, c.name), h('span', { class: 'mute' }, `  ${c.type}${c.default && !c.auto ? `, default ${c.default}` : ''}`)), h('div', { class: 'val' }, input, mode)),
      read: () => (mode.value === 'default' ? undefined : old && now() === was ? undefined : now()) };
  }).filter(Boolean);
  const f = form(fields.map((x) => x.el), old ? 'Save' : 'Add row', async () => {
    const values = Object.fromEntries(fields.map((x) => [x.c.name, x.read()]).filter(([, v]) => v !== undefined));
    if (old && !Object.keys(values).length) { dlg.close(); return; }
    await (old ? send('row-change', { values, rowId: t.rowIds[i] }, 'Row saved', dlg) : send('row-add', { values }, 'Row added', dlg));
  });
  const dlg = dialog(old ? 'Edit this row' : 'Add a row', f, h('p', {}), h('div', { class: 'row' }, btn('Cancel', () => dlg.close()), old && btn('Delete this row', () => confirmClick('Delete this row?', 'It cannot be brought back, except from a backup.', 'Delete', () => send('row-delete', { rowId: t.rowIds[i] }, 'Row deleted', dlg)), 'danger')));
  dlg.style.maxWidth = '640px';
}

async function columnDialog(d, c, send) {
  const types = (await api('GET', '/databases')).types[d.engine].filter((x) => c || !/serial|auto_increment/i.test(x));
  const fixed = c?.auto;
  const f = form([
    field('Name', 'name', { value: c?.name ?? '', required: true, mono: true, placeholder: 'phone' }),
    field('Type', 'type', { value: c?.type ?? (d.engine === 'postgres' ? 'text' : 'varchar(255)'), required: true, mono: true, list: 'types', readonly: fixed === 'fixed', hint: 'Pick one or type it.' }), h('datalist', { id: 'types' }, types.map((x) => h('option', { value: x }))),
    field('Default', 'default', { value: c?.default ?? '', mono: true, readonly: !!fixed, placeholder: "0, now() or 'new'", hint: fixed ? 'The database fills in this column by itself.' : "Used when no value is given. Put text in quotes, like 'new'. Leave empty for none." }),
    check('Must always have a value', 'required', c ? !c.nullable : false),
    c ? h('p', { class: 'small mute' }, 'Apps that use this column need the same change in their code.') : check('No two rows may have the same value', 'unique', false),
  ], c ? 'Save' : 'Add column', async (x) => send(c ? 'column-change' : 'column-add', { ...x, column: c?.name }, c ? 'Column saved' : 'Column added', dlg));
  const dlg = dialog(c ? `Edit ${c.name}` : 'Add a column', f, h('p', {}), btn('Cancel', () => dlg.close()));
}

const WORDS = ['SELECT', 'FROM', 'WHERE', 'ORDER BY', 'GROUP BY', 'LIMIT', 'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM', 'JOIN', 'LEFT JOIN', 'ON', 'AND', 'OR', 'NOT', 'IS NULL', 'IS NOT NULL', 'LIKE', 'IN', 'BETWEEN', 'DISTINCT', 'COUNT(*)', 'SUM(', 'DESC', 'ASC', 'HAVING', 'CREATE TABLE', 'ALTER TABLE', 'DROP TABLE'];

async function dbQuery(d, path) {
  const tables = await api('GET', `${path}/schema`).catch(() => []);
  const out = h('div', { class: 'wide' }), words = h('div', { class: 'chips words' }), chips = h('div', { class: 'chips' });
  const f = form([field('SQL', 'sql', { type: 'area', mono: true, rows: 8, required: true, value: draft, placeholder: 'SELECT * FROM customers LIMIT 20;', hint: 'Runs directly on this database, including changes and deletes. Ctrl+Enter runs it.' }), words], 'Run', async (x) => {
    out.replaceChildren();
    const r = await api('POST', `${path}/query`, x);
    out.replaceChildren(r.notes && h('p', { class: 'mute' }, r.notes), r.columns.length ? grid(r.columns, r.rows) : h('p', { class: 'ok' }, 'Done.'), r.columns.length ? h('p', { class: 'small mute' }, r.total > r.rows.length ? `Showing the first ${r.rows.length} of ${r.total} rows` : `${r.total} rows`) : '');
  });
  f.style.maxWidth = 'none'; draft = '';
  const box = f.elements.sql;

  // While typing: names and words that start with what is being typed. Tab takes the first one.
  const typed = () => /[\w$]+$/.exec(box.value.slice(0, box.selectionStart))?.[0] ?? '';
  const put = (w) => { const end = box.selectionStart, from = end - typed().length; box.setRangeText(w, from, end, 'end'); box.focus(); suggest(); };
  let best = '';
  const suggest = () => {
    const t = typed().toLowerCase(); best = '';
    if (!t) { words.replaceChildren(); return; }
    const used = tables.filter((x) => new RegExp(`\\b${x.name.replace(/\W/g, '\\$&')}\\b`, 'i').test(box.value));
    const names = [...(used.length ? used : tables).flatMap((x) => x.columns), ...tables.map((x) => x.name)].map((n) => nameOf(d, n));
    const list = [...new Set([...names, ...WORDS])].filter((w) => w.toLowerCase().replace(/^["`]/, '').startsWith(t) && w.toLowerCase() !== t).slice(0, 10);
    best = list[0] ?? '';
    words.replaceChildren(...list.map((w, i) => chip(w, () => put(w), i ? undefined : 'Tab takes this one')));
  };
  box.addEventListener('input', suggest); box.addEventListener('click', suggest);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); f.requestSubmit(); }
    else if (e.key === 'Tab' && best && !e.shiftKey) { e.preventDefault(); put(best); }
    else if (e.key === 'Escape') { best = ''; words.replaceChildren(); }
  });

  const pick = h('select', { 'aria-label': 'Table' }, tables.map((t, i) => h('option', { value: i }, t.schema && t.schema !== 'public' ? `${t.schema}.${t.name}` : t.name)));
  pick.style.width = 'auto';
  const draw = () => chips.replaceChildren(...ideas(d, tables[pick.value]).map(([label, sql]) => chip(label, () => { box.value = sql; box.focus(); words.replaceChildren(); }, sql)));
  pick.addEventListener('change', draw); if (tables.length) draw();
  return [tables.length > 0 && section('Suggestions', h('div', { class: 'row' }, 'For the table', pick, chips)), f, h('br', {}), out];
}

/** A random password from the chosen kinds of characters, with at least one of each. */
function makePassword(kinds, length) {
  const pick = (s) => { const max = 256 - (256 % s.length); for (;;) { const [b] = crypto.getRandomValues(new Uint8Array(1)); if (b < max) return s[b % s.length]; } };
  for (;;) { const p = Array.from({ length }, () => pick(kinds.join(''))).join(''); if (kinds.every((k) => [...k].some((c) => p.includes(c)))) return p; }
}
function passwordMaker(input) {
  const KINDS = [['Uppercase', 'ABCDEFGHJKLMNPQRSTUVWXYZ'], ['Lowercase', 'abcdefghijkmnpqrstuvwxyz'], ['Numbers', '23456789'], ['Symbols', '._~-']];
  const boxes = KINDS.map(([l], i) => h('label', { class: 'c' }, h('input', { type: 'checkbox', checked: i < 3 }), h('span', {}, l)));
  const len = h('input', { type: 'number', min: 12, max: 100, value: 24, 'aria-label': 'Length' }); len.style.width = '84px';
  const make = () => {
    const kinds = KINDS.filter((_, i) => boxes[i].firstChild.checked).map((k) => k[1]);
    if (!kinds.length) throw new Error('Tick at least one kind of character.');
    input.value = makePassword(kinds, Math.min(100, Math.max(12, Number(len.value) || 24))); input.type = 'text';
    input.dispatchEvent(new Event('made'));
  };
  return h('div', { class: 'note' }, h('div', { class: 'row' }, boxes, h('label', { class: 'row small' }, 'Length', len), btn('Generate', make, 'sm'), btn('Copy', () => (input.value ? copyText(input.value) : toast('There is no password yet.')), 'sm')),
    h('p', { class: 'small mute' }, 'Symbols are . _ ~ and - only, because others break the one-line connection address.'));
}

function dbLogin(d, path) {
  const c = d.credentials, label = d.engine === 'postgres' ? 'PostgreSQL' : 'MySQL';
  const change = () => {
    const pw = field('New password', 'password', { type: 'password', mono: true, autocomplete: 'new-password', minlength: 12, hint: 'At least 12 characters: letters, numbers and . _ ~ - Leave empty to get a strong random one.' });
    const f = form([
      field('User', 'user', { value: c?.user ?? d.owner, mono: true, required: true, hint: 'Lowercase letters, numbers and underscores.' }), pw,
      check('Show the password', 'see', false), passwordMaker(pw.querySelector('input')),
      d.usedBy.length > 0 && check(`Also update and restart what uses it: ${d.usedBy.join(', ')}`, 'updateProjects', true),
      !d.usedBy.length && h('p', { class: 'small warn' }, 'Apps that use the old login stop working until you give them the new one.'),
    ], 'Change login', async (x) => {
      const r = await api('PUT', `${path}/login`, x);
      dlg.close(); render();
      toast(r.problems.length ? `The login changed, but these did not restart: ${r.problems.join(' ')}` : r.updated.length ? `Login changed, and ${r.updated.join(', ')} updated` : 'Login changed');
    });
    f.elements.password.addEventListener('made', () => { f.elements.see.checked = true; });
    f.elements.see.addEventListener('change', () => { f.elements.password.type = f.elements.see.checked ? 'text' : 'password'; });
    const dlg = dialog('Change the login', f, h('p', {}), btn('Cancel', () => dlg.close()));
    dlg.style.maxWidth = '600px';
  };
  const known = d.owner && !['postgres', 'root'].includes(d.owner);
  return [h('div', { class: 'note' }, h('p', {}, h('strong', {}, 'What this is for. '), `Your app needs this login to read and save data in ${label}. It works only for this one database, and only for programs on this server, so nobody on the internet can use it.`),
    c && h('p', {}, d.usedBy.length ? `Used now by ${d.usedBy.join(', ')}.` : 'To use it, open your service, go to Environment and choose "Insert database login".')),
  c ? [section('In one line', h('p', { class: 'mute' }, 'Most apps accept this as DATABASE_URL.'), h('div', { class: 'list' }, detail('Connection address', c.url, true))),
    section('One by one', h('div', { class: 'list' }, detail('Host', c.host), detail('Port', String(c.port)), detail('Database', c.database), detail('User', c.user), detail('Password', c.password, true))),
    h('div', { class: 'row' }, btn('Change user or password', change), btn('Copy as .env lines', () => copyText(c.env)))]
    : [h('p', {}, `This database was created outside DeckPanel, so its password is not known here. Your app's existing .env file has it.${known ? ' If you change the login, apps using the old one stop working until you update them.' : ''}`),
      known && btn('Set a new login', change)]];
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
  const kind = (file) => (/-(auto|daily)\./.test(file) ? 'Automatic' : /before-restore/.test(file) ? 'Saved before a restore' : /before-delete/.test(file) ? 'Saved before deleting' : /-upload\./.test(file) ? 'Uploaded by you' : 'Made by you');
  const restore = (file) => confirmTyped('Restore this backup?', `The current data in ${d.name} is replaced by this backup. A copy of the current data is saved first.`, d.name, 'Restore', async () => { const job = await api('POST', `${path}/restore`, { file }); jobDialog(job).then(render); });

  return [facts([['Backup files', String(backups.length)], ['They use', bytes(total)], ['Newest', newest ? ago(newest.time) : 'None yet'], ['Next', d.nextBackup ? clock(d.nextBackup, st.offset) : 'Off'], ['Free disk space', `${bytes(room.free)} of ${bytes(room.total)}`, 1 - room.free / room.total]]),
    section('Backup files', h('div', { class: 'row' }, btn('Back up now', async () => { await jobDialog(await api('POST', `${path}/backup`)); render(); }, 'main'), btn('Upload a backup', () => uploadDialog(d, path, restore))),
      h('p', { class: 'small mute' }, h('br', {}), d.engine === 'postgres' ? '"Back up now" saves a .dump file here on the server. That is PostgreSQL\'s own compressed backup format. "Restore" puts it back into this database, "Download" saves a copy on your computer.' : '"Back up now" saves a .sql file here on the server. "Restore" puts it back into this database, "Download" saves a copy on your computer.'),
      backups.length ? h('div', { class: 'list' }, h('div', { class: 'item pick' }, all, count, h('span', {}), h('div', { class: 'row' }, get, del)),
        backups.map((b, i) => h('label', { class: 'item pick' }, boxes[i], h('div', {}, h('strong', {}, new Date(b.time).toLocaleString()), h('div', { class: 'small mute' }, `${kind(b.file)}${i === 0 ? ', newest' : ''}`)), h('div', { class: 'small' }, bytes(b.size), h('div', {}, h('code', { class: 'mute' }, b.file))),
          h('div', { class: 'row' }, h('a', { class: 'btn sm', href: `/api${path}/backups/${enc(b.file)}`, download: b.file }, 'Download'),
            btn('Restore', () => restore(b.file), 'sm'))))) : h('p', { class: 'mute' }, 'No backups yet.')),
    section('Schedule', panel(f)),
    h('p', { class: 'small mute' }, 'A backup holds this database only. Your code is safe on GitHub, but files your app saves on this server, such as uploads, are not included. Backups are on this same server, so download one now and then.')];
}

/** Sends a file with a progress bar. fetch() cannot show upload progress. */
function uploadDialog(d, path, restore) {
  const pg = d.engine === 'postgres', bar = h('progress', { max: 100, value: 0, hidden: true }), note = h('p', { class: 'small mute', role: 'status' });
  const file = h('input', { type: 'file', name: 'file', accept: pg ? '.dump,.sql,.backup,.gz' : '.sql,.gz', required: true });
  let xhr;
  const f = form([h('label', { class: 'f' }, 'Backup file', file, h('span', { class: 'hint' }, pg ? 'A .dump file (made with pg_dump -Fc) or a .sql file, also as .gz. It must hold one database, not a whole server.' : 'A .sql file made with mysqldump, also as .gz. It must hold one database, not a whole server.')), bar, note], 'Upload', () => new Promise((ok, no) => {
    const x = file.files[0]; xhr = new XMLHttpRequest(); bar.hidden = false;
    xhr.open('PUT', `/api${path}/upload?name=${enc(x.name)}`); xhr.setRequestHeader('x-deckhand', '1'); xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => { bar.value = (e.loaded / e.total) * 100; note.textContent = e.loaded < e.total ? `${bytes(e.loaded)} of ${bytes(e.total)}` : 'Checking the file'; };
    const stop = (m) => { bar.hidden = true; note.textContent = ''; no(new Error(m)); };
    xhr.onerror = () => stop('The upload was interrupted. The file may be damaged, or the connection was lost.');
    xhr.onload = () => {
      let r = {}; try { r = JSON.parse(xhr.responseText); } catch { /* handled below */ }
      if (xhr.status !== 200) return stop(r.error ?? (xhr.status === 413 ? 'The file is too large for this address. Open the panel at the server\'s IP address and port instead.' : `The panel answered with an error (${xhr.status}).`));
      ok(); dlg.close(); render(); return restore(r.file);
    };
    xhr.send(x);
  }));
  const dlg = dialog('Upload a backup', h('p', {}, `The file is saved with the other backups first. ${d.name} changes only after you choose to restore it.`), f, h('p', {}), btn('Cancel', () => dlg.close()));
  dlg.addEventListener('close', () => xhr?.abort());
}

const dbOptions = (d, path) => section('Delete database', panel(h('p', {}, 'Deletes the database and its login. A last backup is saved on the server first.'),
  btn('Delete database', () => confirmTyped(`Delete ${d.name}?`, 'Apps that use it will stop working.', d.name, 'Delete database', async (confirm) => { await api('DELETE', path, { confirm }); go('#/db'); }), 'danger')));
