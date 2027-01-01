// Writes one Nginx site per service, checks it with `nginx -t`, and puts the old file back if the check fails.
import { readFile, readdir, rm, mkdir, lstat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { cfg } from './config.js';
import { run, writeRootFile } from './sys.js';
import { fail, mutex } from './util.js';
import { state } from './store.js';

const lock = mutex();
const ipv6 = existsSync('/proc/net/if_inet6');
const fileName = (key) => `deckhand-${key}.conf`;
const available = (key) => join(cfg.nginxDir, 'sites-available', fileName(key));
const enabled = (key) => join(cfg.nginxDir, 'sites-enabled', fileName(key));

const PROXY_HEADERS = `
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;`;

function body(site) {
  const extra = site.extra ? `\n    ${site.extra.replace(/\r/g, '').split('\n').join('\n    ')}\n` : '';
  const hook = `
    location ^~ /_deckhand/hook/ {
        proxy_pass ${cfg.tls ? 'https' : 'http'}://127.0.0.1:${cfg.port}/hook/;
        client_max_body_size 10m;${PROXY_HEADERS}
    }
`;
  if (site.kind === 'static') {
    return `${hook}${extra}
    root ${site.root};
    index index.html;

    # Never serve hidden files such as .env or .git
    location ~ /\\.(?!well-known/) { deny all; }

    location /assets/ {
        try_files $uri =404;
        expires 7d;
    }

    location / {
        try_files $uri $uri/ ${site.spa ? '/index.html' : '=404'};
    }
`;
  }
  const target = site.kind === 'panel' ? `${cfg.tls ? 'https' : 'http'}://127.0.0.1:${cfg.port}` : `http://127.0.0.1:${site.port}`;
  return `${site.kind === 'panel' ? '' : hook}${extra}
    client_max_body_size ${site.kind === 'panel' ? '20g' : '50m'};

    location / {
        proxy_pass ${target};${PROXY_HEADERS}${site.kind === 'panel' ? '\n        proxy_request_buffering off;' : ''}
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $deckhand_connection;
        proxy_read_timeout 300s;
    }
`;
}

export function render(site, hasIpv6 = ipv6) {
  const names = site.domains.join(' ');
  const listen = (port, flags = '') => `    listen ${port}${flags};\n${hasIpv6 ? `    listen [::]:${port}${flags};\n` : ''}`;
  const acme = `
    location ^~ /.well-known/acme-challenge/ {
        root ${cfg.acmeDir};
        default_type text/plain;
    }
`;
  let out = `# Written by DeckPanel. Changes made here are overwritten; use the panel instead.\nserver {\n${listen(80)}    server_name ${names};\n${acme}`;
  if (!site.ssl) return `${out}${body(site)}}\n`;
  const live = `${cfg.letsencryptDir}/live/${site.ssl.name}`;
  out += `\n    location / { return 301 https://$host$request_uri; }\n}\n\nserver {\n${listen(443, ' ssl http2')}    server_name ${names};\n
    ssl_certificate ${live}/fullchain.pem;
    ssl_certificate_key ${live}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
${body(site)}}\n`;
  return out;
}

/** Finds a site outside this one that already answers for a domain. */
export async function domainOwner(domains, ownKey) {
  for (const p of state.projects) for (const s of p.services) {
    if (`${p.id}.${s.id}` === ownKey) continue;
    const hit = domains.find((d) => s.domains.includes(d));
    if (hit) return `${hit} is already used by ${p.name} / ${s.name}.`;
  }
  const panel = state.settings.panel;
  if (ownKey !== 'panel' && panel && domains.includes(panel.domain)) return `${panel.domain} is used by the panel itself.`;
  for (const dir of ['sites-enabled', 'conf.d']) {
    let files = [];
    try { files = await readdir(join(cfg.nginxDir, dir)); } catch {}
    for (const f of files) {
      if (f.startsWith('deckhand-')) continue;
      const text = await readFile(join(cfg.nginxDir, dir, f), 'utf8').catch(() => '');
      for (const m of text.replace(/#.*$/gm, '').matchAll(/server_name\s+([^;]+);/g)) {
        const hit = domains.find((d) => m[1].split(/\s+/).includes(d));
        if (hit) return `${hit} is already set up in ${join(cfg.nginxDir, dir, f)}, outside DeckPanel. Remove that site first (delete the file from ${dir} and run "systemctl reload nginx"), then try again.`;
      }
    }
  }
  return null;
}

async function reload() {
  await run('nginx', ['-t']);
  const active = await run('systemctl', ['is-active', 'nginx'], { allowFail: true });
  await run('systemctl', [active.out.trim() === 'active' ? 'reload' : 'restart', 'nginx']);
}

export const applySite = (site) => lock(async () => {
  if (!site.domains.length) return removeNow(site.key);
  const path = available(site.key);
  const before = await readFile(path, 'utf8').catch(() => null);
  const wasEnabled = existsSync(enabled(site.key));
  await writeRootFile(join(cfg.nginxDir, 'conf.d', 'deckhand-upgrade.conf'),
    'map $http_upgrade $deckhand_connection { default upgrade; "" close; }\n');
  await writeRootFile(path, render(site));
  await mkdir(join(cfg.nginxDir, 'sites-enabled'), { recursive: true });
  if (!(await lstat(enabled(site.key)).catch(() => null))) await run('ln', ['-s', path, enabled(site.key)]);
  try { await reload(); }
  catch (e) {
    if (before !== null) await writeRootFile(path, before); else await rm(path, { force: true });
    if (!wasEnabled) await rm(enabled(site.key), { force: true });
    fail(`Nginx refused this configuration, so the previous one was kept.\n${e.message}`);
  }
});

/** Sites written by an older panel version get the current settings. */
export async function refreshPanelSite() {
  const panel = state.settings.panel;
  if (!panel?.ssl) return;
  const site = { key: 'panel', kind: 'panel', domains: [panel.domain], ssl: panel.ssl };
  if (await readFile(available('panel'), 'utf8').catch(() => '') !== render(site)) await applySite(site);
}

async function removeNow(key) {
  if (!existsSync(available(key)) && !existsSync(enabled(key))) return;
  await rm(enabled(key), { force: true });
  await rm(available(key), { force: true });
  await reload();
}
export const removeSite = (key) => lock(() => removeNow(key));

/** Gets (or extends) a free Let's Encrypt certificate. The HTTP site must already be live. */
export async function issueCert(name, domains, job) {
  await mkdir(cfg.acmeDir, { recursive: true });
  const email = state.settings.email;
  try {
    await run('certbot', ['certonly', '--webroot', '-w', cfg.acmeDir, '--cert-name', name,
      ...domains.flatMap((d) => ['-d', d]), '--non-interactive', '--agree-tos', '--keep-until-expiring', '--renew-with-new-domains',
      '--deploy-hook', 'systemctl reload nginx',
      ...(email ? ['-m', email] : ['--register-unsafely-without-email'])], { onData: job.write, timeout: 5 * 60_000 });
  } catch {
    fail(`The certificate could not be issued, so the site stays on plain HTTP for now. Check that:
  - each domain has an A record pointing to this server's IP address (new records can take a few minutes)
  - each domain has no AAAA record, or one that points to this server
  - ports 80 and 443 are open in your VPS provider's firewall
  - if you use Cloudflare, the record is set to "DNS only" (grey cloud) until the certificate is issued
Then try again.`);
  }
  return { name, domains: [...domains] };
}
export const deleteCert = (name) => run('certbot', ['delete', '--cert-name', name, '--non-interactive'], { allowFail: true });

export async function webGroup() {
  const conf = await readFile(join(cfg.nginxDir, 'nginx.conf'), 'utf8').catch(() => '');
  return conf.match(/^\s*user\s+([a-z_][a-z0-9_-]*)/m)?.[1] ?? 'www-data';
}
