// Every path the panel touches, in one place. Tests and demo mode override them.
import { readFileSync } from 'node:fs';

const e = process.env;
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const cfg = {
  version: pkg.version,
  port: Number(e.DECKHAND_PORT || 8787),
  host: e.DECKHAND_HOST || '0.0.0.0',
  tls: e.DECKHAND_TLS !== '0',
  dataDir: e.DECKHAND_DATA || '/var/lib/deckhand',
  appsDir: e.DECKHAND_APPS || '/srv/deckhand/apps',
  runtimesDir: e.DECKHAND_RUNTIMES || '/srv/deckhand/runtimes',
  etcDir: e.DECKHAND_ETC || '/etc/deckhand',
  nginxDir: e.DECKHAND_NGINX || '/etc/nginx',
  systemdDir: e.DECKHAND_SYSTEMD || '/etc/systemd/system',
  letsencryptDir: e.DECKHAND_LETSENCRYPT || '/etc/letsencrypt',
  backupDir: e.DECKHAND_BACKUPS || '/var/backups/deckhand',
  acmeDir: e.DECKHAND_ACME || '/var/www/deckhand-acme',
  allowLocalGit: e.DECKHAND_ALLOW_LOCAL_GIT === '1', // used only by the automated test
};
