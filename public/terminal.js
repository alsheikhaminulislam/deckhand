// The terminal at the bottom of every page. The server keeps each shell running, so it survives page reloads.
import { h, api, icon } from './ui.js';

const sessions = new Map();
let dock, tabsEl, screens, active, lib, big = false;
const setHeight = (px) => { document.documentElement.style.setProperty('--dock', `${px}px`); };
const wanted = () => (big ? innerHeight - 52 : Math.min(innerHeight - 120, Math.max(160, Number(localStorage.getItem('dock')) || 340)));

const THEME = { background: '#111214', foreground: '#f1f3f4', cursor: '#d4f54a', cursorAccent: '#111214', selectionBackground: '#4a5230', black: '#21252e', red: '#ff8b80', green: '#4fd08a', yellow: '#f0bc55', blue: '#74bcff', magenta: '#d3a4ff', cyan: '#62d6e0', white: '#d5d9e0', brightBlack: '#6f7888', brightRed: '#ffb0a8', brightGreen: '#86e6b1', brightYellow: '#ffd98c', brightBlue: '#a9d6ff', brightMagenta: '#e5caff', brightCyan: '#9cebf1', brightWhite: '#ffffff' };

function build() {
  tabsEl = h('div', { class: 'row', role: 'tablist' }); tabsEl.style.cssText = 'flex-wrap:nowrap;gap:2px;align-items:stretch';
  screens = h('div', { class: 'screens' });
  const grip = h('div', { class: 'grip', title: 'Drag to resize' });
  grip.addEventListener('pointerdown', (e) => {
    grip.setPointerCapture(e.pointerId); big = false;
    const move = (ev) => { const v = Math.round(innerHeight - ev.clientY); localStorage.setItem('dock', v); setHeight(wanted()); };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', () => { grip.removeEventListener('pointermove', move); fit(); }, { once: true });
  });
  const act = (name, label, fn) => h('button', { type: 'button', 'aria-label': label, title: label, onclick: fn }, icon(name));
  dock = h('div', { class: 'dock', role: 'region', 'aria-label': 'Terminal' }, grip,
    h('div', { class: 'bar2' }, tabsEl, act('plus', 'New server terminal', () => openTerminal({})), h('div', { class: 'gap' }),
      act('max', 'Full size or normal size', () => { big = !big; setHeight(wanted()); fit(); }), act('close', 'Hide the terminal (it keeps running)', hide)), screens);
}
addEventListener('resize', () => { if (dock?.isConnected) { setHeight(wanted()); fit(); } });

function fit() {
  const s = sessions.get(active);
  if (!s?.term || !dock.isConnected) return;
  s.fit.fit();
  clearTimeout(s.timer);
  s.timer = setTimeout(() => tellSize(s), 80);
}
function tellSize(s) {
  const size = `${s.term.cols}x${s.term.rows}`;
  if (s.size !== size && s.say({ t: 'size', cols: s.term.cols, rows: s.term.rows })) s.size = size;
}

function show(key) {
  active = key;
  for (const s of sessions.values()) { s.el.hidden = s !== sessions.get(key); s.tab.toggleAttribute('data-on', s === sessions.get(key)); }
  fit(); sessions.get(key)?.term?.focus();
}

function drop(s) {
  s.closed = true; clearTimeout(s.retry); s.ws?.close(); s.term?.dispose(); s.el.remove(); s.tab.remove(); sessions.delete(s.key);
  if (!sessions.size) hide(); else if (active === s.key) show([...sessions.keys()].at(-1));
}

const load = () => (lib ??= Promise.all([import('/vendor/xterm.js'), import('/vendor/addon-fit.js'), document.fonts.load('13px "Geist Mono"').catch(() => {})])
  .then(([x, f]) => ({ Terminal: x.Terminal, FitAddon: f.FitAddon })).catch((e) => { lib = null; throw e; }));
/** Fetched quietly after signing in, so the first terminal opens at once. */
export const warmUp = () => { load().catch(() => {}); };

let count = 0;
/** One tab. `target` is an existing terminal ({ id }) or where to open a new one. The tab appears before the server answers. */
async function add(target, label) {
  const s = { key: ++count, id: target.id, target, el: h('div', { class: 'screen' }), say: () => false, replaying: true, tries: 0 };
  const title = h('button', { type: 'button', onclick: () => show(s.key) }, label);
  s.name = (t) => { title.textContent = t.kind === 'server' ? 'Server (root)' : t.label; };
  s.tab = h('div', { class: 'tab' }, title, h('button', { type: 'button', 'aria-label': `End ${label}`, title: 'End this terminal', onclick: () => { if (s.id) api('DELETE', `/terminals/${s.id}`).catch(() => {}); drop(s); } }, icon('close')));
  const wait = h('p', { class: 'wait' }, 'Opening the terminal');
  s.el.append(wait);
  sessions.set(s.key, s); tabsEl.append(s.tab); screens.append(s.el); show(s.key);
  let x;
  try { x = await load(); } catch { wait.textContent = 'The terminal could not be loaded. Close this tab and try again.'; return; }
  if (s.closed) return;
  const term = s.term = new x.Terminal({ fontFamily: '"Geist Mono", ui-monospace, Consolas, monospace', fontSize: 13.5, lineHeight: 1.25, cursorBlink: true, scrollback: 5000, theme: THEME });
  s.fit = new x.FitAddon();
  wait.remove(); term.loadAddon(s.fit); term.open(s.el);
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey || e.altKey) return true;
    if (e.code === 'Backquote') return false;
    if (e.code === 'KeyV') return false; // let the browser paste
    if (e.code === 'KeyC' && term.hasSelection()) { navigator.clipboard.writeText(term.getSelection()).catch(() => {}); term.clearSelection(); e.preventDefault(); return false; }
    return true;
  });
  term.onData((d) => { if (!s.replaying) s.say({ t: 'in', d }); });
  if (active === s.key) { s.fit.fit(); term.focus(); }
  join(s);
}

function join(s) {
  const q = new URLSearchParams(s.id ? { id: s.id } : { ...s.target, cols: s.term.cols, rows: s.term.rows });
  const ws = s.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/terminal?${q}`);
  let over = false;
  s.say = (m) => { if (ws.readyState !== 1) return false; ws.send(JSON.stringify(m)); return true; };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'data') s.term.write(m.d);
    else if (m.t === 'open') { s.id = m.id; s.name(m); s.tries = 0; s.size = ''; tellSize(s); }
    // Programs' old questions in the replayed text must not be answered a second time.
    else if (m.t === 'replay') { s.term.reset(); s.replaying = true; s.term.write(m.d, () => { s.replaying = false; }); }
    else if (m.t === 'end') { over = true; if (!s.closed) drop(s); }
    else if (m.t === 'error') { over = true; s.term.write(`\r\n\x1b[33m${m.gone ? 'This terminal has ended. Close it and open a new one.' : m.d}\x1b[0m\r\n`); }
  };
  ws.onclose = () => {
    if (over || s.closed) return;
    // Without an id the server may or may not have started it, so a new try could leave a second shell behind.
    if (!s.id || s.tries >= 20) { s.term.write('\r\n\x1b[33mNo connection to the server. Close this tab and open a new terminal.\x1b[0m\r\n'); return; }
    if (!s.tries++) s.term.write('\r\n\x1b[33mConnection lost. Trying again.\x1b[0m\r\n');
    s.retry = setTimeout(() => join(s), Math.min(5000, 400 * s.tries));
  };
}

function appear() {
  if (!dock) build();
  if (!dock.isConnected) { document.querySelector('.shell').append(dock); setHeight(wanted()); }
}
export function hide() { dock?.remove(); setHeight(0); big = false; }

let first = true;
/** Opens the terminal; with a target, a new one inside that service's folder. */
export async function openTerminal(target) {
  appear();
  if (target) { first = false; add(target, target.service ?? 'Server (root)'); return; }
  if (sessions.size) { show(sessions.has(active) ? active : [...sessions.keys()].at(-1)); return; }
  // After a page reload the shells are still there: bring them back instead of opening another.
  const old = first ? await api('GET', '/terminals').catch(() => []) : [];
  first = false;
  if (sessions.size) return;
  for (const t of old) add({ id: t.id }, t.kind === 'server' ? 'Server (root)' : t.label);
  if (!old.length) add({}, 'Server (root)');
}
export const toggleTerminal = () => (dock?.isConnected ? hide() : openTerminal());
/** Signing out ends every terminal on the server too. */
export function forget() { for (const s of [...sessions.values()]) drop(s); hide(); first = true; }
