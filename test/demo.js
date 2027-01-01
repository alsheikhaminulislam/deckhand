// Runs the panel on your own computer with a pretend server behind it. Nothing outside .demo/ is touched.
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

const dir = resolve(import.meta.dirname, '../.demo');
const at = (n) => resolve(dir, n);
Object.assign(process.env, {
  DECKHAND_FAKE: resolve(import.meta.dirname, 'fake-system.js'), DECKHAND_TLS: '0', DECKHAND_HOST: '127.0.0.1', DECKHAND_PORT: process.env.DECKHAND_PORT || '8787',
  DECKHAND_DATA: at('data'), DECKHAND_APPS: at('apps'), DECKHAND_RUNTIMES: at('runtimes'), DECKHAND_ETC: at('etc'), DECKHAND_NGINX: at('nginx'), DECKHAND_SYSTEMD: at('systemd'),
  DECKHAND_LETSENCRYPT: at('letsencrypt'), DECKHAND_BACKUPS: at('backups'), DECKHAND_ACME: at('acme'),
});
mkdirSync(at('systemd'), { recursive: true });
const { setPassword } = await import('../lib/auth.js');
await setPassword('demo-password');
await import('../server.js');
console.log(`Demo: http://127.0.0.1:${process.env.DECKHAND_PORT}  password: demo-password`);
