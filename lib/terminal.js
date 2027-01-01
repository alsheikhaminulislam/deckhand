// Real terminals in the browser. `script` provides the terminal device; the browser draws it with xterm.js.
import { run } from './sys.js';
import { randomHex, fail } from './util.js';
import { ACTIVATE } from './python.js';

const open = new Map();
const KEEP = 200_000, IDLE = 30 * 60_000;
const size = (v, min, max, normal) => (Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : normal);

export function openTerminal({ label, kind, user, cwd, env, setup = '', cols, rows }) {
  if (open.size >= 8) fail('Eight terminals are already open. Close one first.');
  const t = { id: randomHex(16), label, kind, log: '', tty: '', listeners: new Set(), waiting: new Set(), control: null, left: Date.now(), cols: size(cols, 20, 500, 100), rows: size(rows, 4, 300, 24) };
  open.set(t.id, t);
  const emit = (event, data) => { for (const l of t.listeners) l(event, data); };
  // The first thing printed is the terminal's own device name, which resizing needs. Browsers never see it.
  const start = `stty sane cols ${t.cols} rows ${t.rows}; printf '\\033]7777;%s\\007' "$(tty)"; ${kind === 'project' ? `${setup}${ACTIVATE}; exec bash` : 'exec bash -l'}`;
  run('script', ['-qfc', start, '/dev/null'], {
    user, cwd, timeout: 0, allowFail: true, maxBuffer: 0, env: { ...env, TERM: 'xterm-256color', DECKHAND_TERMINAL: '1' },
    onStart: (c) => { t.control = c; },
    onData: (text) => {
      if (!t.tty) { const m = /\x1b\]7777;(\/dev\/pts\/\d+)\x07/.exec(text); if (m) { t.tty = m[1]; text = text.replace(m[0], ''); } }
      t.log = (t.log + text).slice(-KEEP);
      emit('data', text);
    },
  }).catch((e) => emit('data', `\r\n${e.message}\r\n`)).finally(() => { open.delete(t.id); emit('end'); t.listeners.clear(); });
  return view(t);
}

const view = ({ id, label, kind }) => ({ id, label, kind });
export const listTerminals = () => [...open.values()].map(view);
export const getTerminal = (id) => open.get(id) ?? fail('That terminal is closed.', 404);

/** Joins a browser to a terminal. It first gets what was printed so far, then everything new. */
export function connect(id, ws) {
  const t = getTerminal(id);
  const listener = (event, data) => {
    if (event === 'end') { ws.send({ t: 'end' }); ws.close(); return; }
    ws.send({ t: 'data', d: data });
    if (ws.full()) { t.waiting.add(ws); t.control?.pause?.(); } // a slow line must not fill the panel's memory
  };
  const go = () => { if (t.waiting.delete(ws) && !t.waiting.size) t.control?.resume?.(); };
  ws.onmessage = (m) => {
    if (m?.t === 'in' && typeof m.d === 'string') t.control?.write(m.d);
    else if (m?.t === 'size') resize(id, m.cols, m.rows).catch(() => {});
  };
  ws.ondrain = go;
  ws.onclose = () => { t.listeners.delete(listener); t.left = Date.now(); go(); };
  ws.send({ t: 'open', ...view(t) });
  ws.send({ t: 'replay', d: t.log });
  t.listeners.add(listener);
}
export async function resize(id, cols, rows) {
  const t = getTerminal(id);
  t.cols = size(cols, 20, 500, t.cols); t.rows = size(rows, 4, 300, t.rows);
  if (t.tty) await run('stty', ['-F', t.tty, 'cols', String(t.cols), 'rows', String(t.rows)], { allowFail: true });
}
export const closeTerminal = (id) => getTerminal(id).control?.kill();
export const closeAll = () => { for (const t of open.values()) t.control?.kill(); };

// A forgotten root shell should not stay open forever.
setInterval(() => { for (const t of open.values()) if (!t.listeners.size && Date.now() - t.left > IDLE) t.control?.kill(); }, 60_000).unref();
