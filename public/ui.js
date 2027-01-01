// Small building blocks. Text always goes in as text nodes, so data can never become markup.
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), use = document.createElementNS(NS, 'use');
  svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true'); use.setAttribute('href', `/icons.svg#${name}`);
  svg.append(use); return svg;
}
export const enc = encodeURIComponent;
export const section = (title, ...kids) => h('section', {}, title && h('h2', {}, title), kids);
/** A bordered block for forms and text. */
export const panel = (...kids) => h('div', { class: 'panel' }, kids);
export const facts = (list) => h('dl', { class: 'facts' }, list.filter(Boolean).map(([label, value, used]) => {
  const bar = used != null && h('i', { class: used > 0.9 && 'hot' });
  if (bar) bar.style.width = `${Math.min(100, Math.max(1, used * 100))}%`;
  return h('div', {}, h('dt', {}, label), h('dd', {}, value), bar && h('div', { class: 'bar' }, bar));
}));
/** A search box that hides the rows that do not contain what is typed. `rows` are [element, text] pairs. */
export function finder(label, rows) {
  const none = h('p', { class: 'mute', hidden: true }, 'Nothing matches.');
  const box = h('input', { type: 'search', placeholder: label, 'aria-label': label, oninput: () => {
    const q = box.value.trim().toLowerCase(); let n = 0;
    for (const [el, text] of rows) { el.hidden = !text.toLowerCase().includes(q); n += !el.hidden; }
    none.hidden = n > 0;
  } });
  box.classList.add('find');
  return { box, none };
}
export const grid = (columns, rows) => h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, columns.map((c) => h('th', {}, c)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => (c instanceof Node ? h('td', {}, c) : h('td', { class: 'cell', title: c }, c))))))));
const STATES = { running: 'ok', live: 'ok', success: 'ok', crashing: 'bad', failed: 'bad', stopped: 'mute', 'not deployed': 'mute', busy: 'warn busy' };
export const badge = (s, text = s) => h('span', { class: `state ${STATES[s] ?? 'warn'}` }, text);

export async function api(method, path, body) {
  const res = await fetch(`/api${path}`, { method, headers: { 'x-deckhand': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) })
    .catch(() => { throw new Error('The panel did not answer. Check your connection and try again.'); });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const e = new Error(data.error || `The panel answered with an error (${res.status}).`);
  e.status = res.status;
  if (res.status === 401 && path !== '/login') dispatchEvent(new Event('signed-out'));
  throw e;
}

let toastTimer;
export function toast(text) {
  const t = document.getElementById('toast');
  t.textContent = text; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 4500);
}

/** A button that runs an async action, blocks double clicks and shows errors. */
export function btn(label, onclick, cls = '') {
  const b = h('button', { type: 'button', class: `btn ${cls}` }, label);
  if (Array.isArray(label) && label.length === 1) b.classList.add('icononly');
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await onclick(); } catch (e) { toast(e.message); } finally { b.disabled = false; }
  });
  return b;
}

export const field = (label, name, o = {}) => {
  const { hint, type = 'text', options, mono, ...rest } = o;
  const input = options
    ? h('select', { name }, options.map((x) => { const [v, t] = Array.isArray(x) ? x : [x, x]; return h('option', { value: v, selected: v === rest.value }, t); }))
    : type === 'area' ? h('textarea', { name, class: mono && 'mono', spellcheck: 'false', rows: 4, ...rest }) : h('input', { name, type, class: mono && 'mono', autocomplete: 'off', spellcheck: 'false', ...rest });
  return h('label', { class: 'f' }, label, input, hint && h('span', { class: 'hint' }, hint));
};
export const check = (label, name, checked) => h('label', { class: 'c' }, h('input', { type: 'checkbox', name, checked: !!checked }), h('span', {}, label));

export function form(kids, submitLabel, onsubmit) {
  const err = h('p', { class: 'err', role: 'alert' });
  const go = h('button', { class: 'btn main' }, submitLabel);
  const f = h('form', { class: 'fields' }, kids, err, h('div', { class: 'row' }, go));
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.textContent = ''; go.disabled = true;
    const data = {};
    for (const el of f.elements) if (el.name) data[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    try { await onsubmit(data, f); } catch (e) { err.textContent = e.message; } finally { go.disabled = false; }
  });
  return f;
}

export function dialog(title, ...kids) {
  const d = h('dialog', { 'aria-label': title }, h('h2', {}, title), kids);
  d.addEventListener('close', () => d.remove());
  document.body.append(d); d.showModal();
  return d;
}

/** Asks the person to type a name before something is deleted. */
export function confirmTyped(title, text, name, label, action) {
  const box = h('input', { name: 'confirm', autocomplete: 'off', spellcheck: 'false', class: 'mono', 'aria-label': `Type ${name}` });
  const tell = h('span', { class: 'hint', role: 'status' });
  const f = form(h('label', { class: 'f' }, h('span', {}, 'To go on, type this name in the box:'), h('mark', { class: 'name' }, name), box, tell), label, async ({ confirm }) => {
    if (confirm.trim() !== name) throw new Error(`Type exactly: ${name}`);
    await action(name); d.close();
  });
  const go = f.querySelector('.btn.main'); go.classList.replace('main', 'danger');
  const look = () => { const v = box.value.trim(), ok = v === name; go.disabled = !ok; tell.textContent = ok ? 'It matches.' : v && !name.startsWith(v) ? `This is different from ${name}` : ''; tell.className = `hint ${ok ? 'ok' : 'bad'}`; };
  box.addEventListener('input', look); look();
  const d = dialog(title, h('p', {}, text), f, h('p', {}), btn('Cancel', () => d.close()));
  box.focus();
}
export function confirmClick(title, text, label, action) {
  const d = dialog(title, h('p', {}, text), h('div', { class: 'row' }, btn(label, async () => { await action(); d.close(); }, 'main'), btn('Cancel', () => d.close())));
}

export const copyable = (text) => h('div', { class: 'copy' }, h('code', {}, text), btn('Copy', async () => {
  try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Select the text and copy it by hand.'); }
}, 'sm'));

/** One login detail. Secret ones stay hidden until asked for; Copy always copies the real value. */
export function detail(label, value, secret) {
  const code = h('code', {}, secret ? '••••••••••••' : value);
  let shown = !secret;
  const eye = secret && btn('Show', () => { shown = !shown; code.textContent = shown ? value : '••••••••••••'; eye.textContent = shown ? 'Hide' : 'Show'; }, 'sm');
  return h('div', { class: 'detail' }, h('span', {}, label), code, h('span', { class: 'row' }, eye, btn('Copy', async () => {
    try { await navigator.clipboard.writeText(value); toast('Copied'); } catch { toast('Show the value, select it and copy it by hand.'); }
  }, 'sm')));
}

const ansi = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[()][A-Z0-9]|\x1b[=>]/g;
export const clean = (t) => t.replace(ansi, '').replace(/\r+\n/g, '\n').replace(/[^\n]*\r/g, '');

export const closers = new Set();
/** A log box fed by the server. onEnd receives { status, error } for jobs. */
export function stream(url, onEnd) {
  const pre = h('pre', { class: 'log', tabindex: '0', 'aria-label': 'Log' });
  const es = new EventSource(`/api${url}`);
  const close = () => { es.close(); closers.delete(close); };
  closers.add(close);
  let raw = '';
  es.addEventListener('open', () => { raw = ''; });
  es.addEventListener('log', (e) => {
    const stick = pre.scrollTop + pre.clientHeight > pre.scrollHeight - 40;
    raw = (raw + JSON.parse(e.data)).slice(-400_000);
    pre.textContent = clean(raw);
    if (stick) pre.scrollTop = pre.scrollHeight;
  });
  es.addEventListener('end', (e) => { close(); onEnd?.(JSON.parse(e.data)); });
  return pre;
}

/** Shows a running job in a dialog; resolves when the person closes it. */
export function jobDialog(job) {
  return new Promise((done) => {
    const status = h('p', { class: 'state busy warn' }, 'Working');
    const d = dialog(job.title, status, stream(`/jobs/${job.id}/stream`, (r) => {
      status.className = `state ${r.status === 'success' ? 'ok' : 'bad'}`;
      status.textContent = r.status === 'success' ? 'Finished' : 'Failed';
    }), h('p', {}), btn('Close', () => d.close()));
    d.style.maxWidth = '880px';
    d.addEventListener('close', done);
  });
}

export const bytes = (n) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`; };
export function ago(t) {
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  for (const [n, u] of [[86400, 'day'], [3600, 'hour'], [60, 'minute']]) if (s >= n) { const v = Math.floor(s / n); return `${v} ${u}${v > 1 ? 's' : ''} ago`; }
  return 'just now';
}

/** The last 24 deploys as small ticks, newest on the right. */
export function ticks(deploys) {
  const d = deploys.slice(0, 24).reverse(), bad = d.filter((x) => x.status === 'failed').length;
  const label = d.length ? `Last ${d.length} deploys: ${d.length - bad} without problems, ${bad} failed` : 'No deploys yet';
  return h('span', { class: 'ticks', role: 'img', 'aria-label': label, title: label }, Array.from({ length: 24 }, (_, i) => d[i - 24 + d.length]).map((x) => h('i', { class: !x ? 'none' : x.status === 'failed' ? 'bad' : x.status === 'running' ? 'busy' : null })));
}
export function svg(tag, props, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(props)) if (v != null) el.setAttribute(k, v);
  el.append(...kids.flat(Infinity)); return el;
}

/** Draws the current page again. */
export const render = () => dispatchEvent(new Event('rerender'));
export const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
export const copyText = async (text) => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Select the text and copy it by hand.'); } };
export const head = (title, sub, actions, crumbs) => h('header', { class: 'top' }, h('div', {},
  h('div', { class: 'crumb' }, [['DeckPanel', '#/'], ...(crumbs ?? [])].map(([t, href]) => [h('a', { href }, t), ' / ']), title),
  h('h1', {}, title), sub && h('div', { class: 'sub' }, sub)), h('div', { class: 'row' }, actions));
export const tabs = (base, list, current) => h('div', { class: 'tabs' }, list.map(([id, label]) => h('a', { href: `${base}/${id}`, 'aria-current': id === current && 'page' }, label)));
