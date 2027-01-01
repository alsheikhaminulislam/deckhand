import { randomBytes, randomInt } from 'node:crypto';
import { parseEnv } from 'node:util';
import { cfg } from './config.js';

/** An error whose message is safe and useful to show in the panel. */
export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export const fail = (message, status) => { throw new UserError(message, status); };

export const randomHex = (bytes = 16) => randomBytes(bytes).toString('hex');
export function randomPassword(length = 24) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return Array.from({ length }, () => chars[randomInt(chars.length)]).join('');
}

export const str = (v) => (typeof v === 'string' ? v.trim() : '');

export function slugify(name) {
  return str(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20).replace(/-+$/, '');
}

const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
export function parseDomains(input) {
  const list = (Array.isArray(input) ? input.join(' ') : str(input)).toLowerCase().split(/[\s,]+/).filter(Boolean)
    .map((d) => d.replace(/^https?:\/\//, '').replace(/\/.*$/, ''));
  for (const d of list) if (!DOMAIN.test(d)) fail(`"${d}" is not a valid domain name.`);
  return [...new Set(list)];
}

/** A folder inside the repository: relative, no "..", no characters Nginx or systemd would interpret. */
export function relPath(input, label = 'Folder') {
  const p = str(input).replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');
  if (p === '' || p === '.') return '';
  if (!/^[A-Za-z0-9._@/-]+$/.test(p) || p.split('/').some((s) => s === '..' || s === '')) fail(`${label} "${p}" is not a valid path inside the repository.`);
  return p;
}

export function oneLine(input, label) {
  const s = str(input);
  if (/[\r\n\0]/.test(s)) fail(`${label} must be a single line.`);
  return s;
}

export function parsePort(input) {
  const n = Number(input);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) fail('Port must be a number from 1024 to 65535.');
  return n;
}

export function parseBranch(input) {
  const b = str(input) || 'main';
  if (!/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(b) || b.includes('..')) fail('That is not a valid branch name.');
  return b;
}

/** Accepts owner/repo, a GitHub web address, an https git URL or an ssh git URL. */
export function parseRepo(input, isPrivate) {
  const raw = str(input);
  const gh = raw.match(/^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/);
  if (gh) {
    const full = `${gh[1]}/${gh[2]}`;
    return { url: isPrivate ? `git@github.com:${full}.git` : `https://github.com/${full}.git`, github: full, private: !!isPrivate };
  }
  if (/^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/[A-Za-z0-9._~/-]+$/.test(raw)) return { url: raw, github: null, private: false };
  if (/^git@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+$/.test(raw)) return { url: raw, github: null, private: true };
  if (cfg.allowLocalGit && /^file:\/\/\/[A-Za-z0-9._/-]+$/.test(raw)) return { url: raw, github: null, private: false };
  return fail('Enter the repository as owner/name, or paste its GitHub address.');
}

/** Parses .env text. The text itself is kept as typed; this is what the running process receives. */
export function envVars(text) {
  const out = {};
  for (const [k, v] of Object.entries(parseEnv(text || ''))) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) out[k] = v;
  return out;
}

/** systemd EnvironmentFile format: inside double quotes only " \ $ and ` need escaping. */
export function systemdEnv(vars) {
  return Object.entries(vars).map(([k, v]) => `${k}="${String(v).replace(/["\\$`]/g, '\\$&')}"\n`).join('');
}

/** Parses CSV as written by psql --csv. */
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Parses the tab-separated output of mysql --batch. */
export function parseMysqlBatch(text) {
  const un = (s) => s.replace(/\\([nt0\\])/g, (_, c) => ({ n: '\n', t: '\t', 0: '\0', '\\': '\\' }[c]));
  return text.split('\n').filter((l, i, a) => i < a.length - 1 || l).map((l) => l.split('\t').map(un));
}

/** Runs async functions one at a time. */
export function mutex() {
  let tail = Promise.resolve();
  return (fn) => { const p = tail.then(fn); tail = p.catch(() => {}); return p; };
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
