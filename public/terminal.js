// The terminal at the bottom of every page. The server keeps each shell running, so it survives page reloads.
import { h, api, icon, toast } from './ui.js';

const sessions = new Map();
let dock, tabsEl, screens, active, lib, big = false;
const setHeight = (px) => { document.documentElement.style.setProperty('--dock', `${px}px`); };
const wanted = () => (big ? innerHeight - 52 : Math.min(innerHeight - 120, Math.max(160, Number(localStorage.getItem('dock')) || 340)));

const THEME = { background: '#0a0b0e', foreground: '#eceef2', cursor: '#74bcff', cursorAccent: '#0a0b0e', selectionBackground: '#2b4a6b', black: '#21252e', red: '#ff8b80', green: '#4fd08a', yellow: '#f0bc55', blue: '#74bcff', magenta: '#d3a4ff', cyan: '#62d6e0', white: '#d5d9e0', brightBlack: '#6f7888', brightRed: '#ffb0a8', brightGreen: '#86e6b1', brightYellow: '#ffd98c', brightBlue: '#a9d6ff', brightMagenta: '#e5caff', brightCyan: '#9cebf1', brightWhite: '#ffffff' };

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
    h('div', { class: 'bar2' }, tabsEl, act('plus', 'New server terminal', () => start({}).catch((e) => toast(e.message))), h('div', { class: 'gap' }),
      act('max', 'Full size or normal size', () => { big = !big; setHeight(wanted()); fit(); }), act('close', 'Hide the terminal (it keeps running)', hide)), screens);
}
addEventListener('resize', () => { if (dock?.isConnected) { setHeight(wanted()); fit(); } });

function fit() {
  const s = sessions.get(active);
  if (!s || !dock.isConnected) return;
  s.fit.fit();
  const size = `${s.term.cols}x${s.term.rows}`;
  if (s.size === size) return;
  s.size = size;
  clearTimeout(s.timer);
  s.timer = setTimeout(() => api('POST', `/terminals/${s.id}/size`, { cols: s.term.cols, rows: s.term.rows }).catch(() => {}), 120);
}

function show(id) {
  active = id;
  for (const s of sessions.values()) { s.el.hidden = s.id !== id; s.tab.toggleAttribute('data-on', s.id === id); }
  fit(); sessions.get(id)?.term.focus();
}

function drop(s) {
  s.es.close(); s.term.dispose(); s.el.remove(); s.tab.remove(); sessions.delete(s.id);
  if (!sessions.size) hide(); else if (active === s.id) show([...sessions.keys()].at(-1));
}

function attach({ id, label, kind }) {
  const term = new lib.Terminal({ fontFamily: '"Geist Mono", ui-monospace, Consolas, monospace', fontSize: 13.5, lineHeight: 1.25, cursorBlink: true, scrollback: 5000, theme: THEME });
  const s = { id, term, fit: new lib.FitAddon(), el: h('div', { class: 'screen' }), replaying: true, keys: '', sending: false };
  s.tab = h('div', { class: 'tab' }, h('button', { type: 'button', onclick: () => show(id) }, kind === 'server' ? 'Server (root)' : label),
    h('button', { type: 'button', 'aria-label': `End ${label}`, title: 'End this terminal', onclick: () => api('DELETE', `/terminals/${id}`).catch(() => {}).then(() => sessions.has(id) && drop(s)) }, icon('close')));
  sessions.set(id, s); tabsEl.append(s.tab); screens.append(s.el);
  term.loadAddon(s.fit); term.open(s.el);
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey || e.altKey) return true;
    if (e.code === 'Backquote') return false;
    if (e.code === 'KeyV') return false; // let the browser paste
    if (e.code === 'KeyC' && term.hasSelection()) { navigator.clipboard.writeText(term.getSelection()).catch(() => {}); term.clearSelection(); e.preventDefault(); return false; }
    return true;
  });
  // Keys go out one request at a time, so they always arrive in the order they were typed.
  const send = async () => {
    if (s.sending) return;
    s.sending = true;
    while (s.keys) {
      const data = s.keys; s.keys = '';
      try { await api('POST', `/terminals/${id}/input`, { data }); } catch (e) { toast(e.message); s.keys = ''; }
    }
    s.sending = false;
  };
  term.onData((data) => { if (!s.replaying) { s.keys += data; send(); } });
  s.es = new EventSource(`/api/terminals/${id}/stream`);
  // After a reconnect the server sends everything again. Programs' old questions in it must not be answered twice.
  let first = true;
  s.es.addEventListener('open', () => { term.reset(); first = true; s.replaying = true; });
  s.es.addEventListener('data', (e) => { if (first) { first = false; term.write(JSON.parse(e.data), () => { s.replaying = false; }); } else term.write(JSON.parse(e.data)); });
  s.es.addEventListener('end', () => sessions.has(id) && drop(s));
  s.es.addEventListener('error', () => { if (s.es.readyState === 2 && sessions.has(id)) { s.es.close(); term.write('\r\n\x1b[33mThis terminal has ended. Close it and open a new one.\x1b[0m\r\n'); } });
}

async function start(target) { const t = await api('POST', '/terminals', { ...target, cols: 100, rows: 24 }); attach(t); show(t.id); }

async function appear() {
  if (!lib) {
    const [x, f] = await Promise.all([import('/vendor/xterm.js'), import('/vendor/addon-fit.js'), document.fonts.load('13px "Geist Mono"')]);
    lib = { Terminal: x.Terminal, FitAddon: f.FitAddon };
  }
  if (!dock) build();
  if (!dock.isConnected) { document.querySelector('.shell').append(dock); setHeight(wanted()); }
}
export function hide() { dock?.remove(); setHeight(0); big = false; }

/** Opens the terminal; with a target, a new one inside that service's folder. */
export async function openTerminal(target) {
  await appear();
  if (!sessions.size) for (const t of await api('GET', '/terminals')) if (!sessions.has(t.id)) attach(t);
  if (target || !sessions.size) await start(target ?? {});
  else show(sessions.has(active) ? active : [...sessions.keys()].at(-1));
}
export const toggleTerminal = () => (dock?.isConnected ? hide() : openTerminal());
/** Signing out ends every terminal on the server too. */
export function forget() { for (const s of [...sessions.values()]) drop(s); hide(); }
