// One administrator password (scrypt), in-memory sessions, and a lockout for repeated wrong guesses.
import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { cfg } from './config.js';
import { fail } from './util.js';

const scryptAsync = promisify(scrypt);
const OPTS = { N: 32768, r: 8, p: 1, maxmem: 64 << 20 };
const file = join(cfg.dataDir, 'auth.json');
const SESSION_MS = 7 * 24 * 3600_000;
const sessions = new Map(); // sha256(token) -> { expires, salt }
const attempts = new Map(); // ip -> { count, until }

// Read each time, so `deckhand reset-password` takes effect (and ends old sessions) without a restart.
const readAuth = () => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const sha = (t) => createHash('sha256').update(t).digest('hex');

export async function setPassword(password) {
  if (typeof password !== 'string' || password.length < 12) fail('Use a password of at least 12 characters.');
  const salt = randomBytes(16).toString('hex');
  const hash = (await scryptAsync(password, salt, 64, OPTS)).toString('hex');
  mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, JSON.stringify({ salt, hash }), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export async function checkPassword(password) {
  const a = readAuth();
  if (!a) fail('No password is set. Run "deckpanel reset-password" on the server.', 403);
  const hash = await scryptAsync(String(password ?? ''), a.salt, 64, OPTS);
  return timingSafeEqual(hash, Buffer.from(a.hash, 'hex'));
}

export async function login(password, ip) {
  const now = Date.now();
  if (attempts.size > 5000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
  const a = attempts.get(ip) ?? { count: 0, until: 0 };
  if (a.until < now) a.count = 0;
  if (a.count >= 6) fail('Too many wrong passwords. Wait 15 minutes and try again.', 429);
  // Counted before the slow check so parallel guesses cannot slip past the limit.
  a.count++; a.until = now + 15 * 60_000; attempts.set(ip, a);
  if (!(await checkPassword(password))) fail('Wrong password.', 401);
  attempts.delete(ip);
  return createSession();
}

export function createSession() {
  const token = randomBytes(32).toString('hex');
  sessions.set(sha(token), { expires: Date.now() + SESSION_MS, salt: readAuth()?.salt });
  return token;
}

export function validSession(token) {
  if (!token) return false;
  const s = sessions.get(sha(token));
  if (!s) return false;
  if (s.expires < Date.now() || s.salt !== readAuth()?.salt) { sessions.delete(sha(token)); return false; }
  return true;
}
export const logout = (token) => token && sessions.delete(sha(token));
export const sessionSeconds = SESSION_MS / 1000;
