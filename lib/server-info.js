// What the Server page shows: load, disk, system services, apps run by PM2 outside DeckPanel, and the firewall.
import os from 'node:os';
import { statfs, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { cfg } from './config.js';
import { run } from './sys.js';
import { state } from './store.js';
import { fail } from './util.js';

async function pm2Alive() {
  const pid = Number(await readFile('/root/.pm2/pm2.pid', 'utf8').catch(() => 0));
  // Asking PM2 anything starts its daemon, so only ask when it is already running.
  return process.env.DECKHAND_FAKE ? true : pid > 0 && existsSync(`/proc/${pid}`);
}

async function pm2List() {
  if (!(await pm2Alive())) return [];
  const r = await run('pm2', ['jlist'], { allowFail: true });
  try {
    return JSON.parse(r.out.slice(r.out.indexOf('[{'))).map((a) => ({ id: a.pm_id, name: a.name, status: a.pm2_env?.status, restarts: a.pm2_env?.restart_time, memory: a.monit?.memory ?? 0, cwd: a.pm2_env?.pm_cwd }));
  } catch { return []; }
}
export async function pm2Action(id, action) {
  if (!['restart', 'stop', 'start'].includes(action)) fail('Unknown action.');
  const app = (await pm2List()).find((a) => String(a.id) === String(id)) ?? fail('That PM2 app does not exist.', 404);
  await run('pm2', [action, String(app.id)]);
  await run('pm2', ['save'], { allowFail: true });
}

async function memory() {
  const text = await readFile('/proc/meminfo', 'utf8').catch(() => '');
  const kb = (k) => Number(text.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))?.[1] ?? 0) * 1024;
  const total = kb('MemTotal') || os.totalmem();
  return { total, used: total - (kb('MemAvailable') || os.freemem()), swap: kb('SwapTotal') };
}

/** Ports the firewall lets in, from lines such as "4000/tcp  ALLOW  Anywhere". */
function allowedPorts(out) {
  const NAMES = { OpenSSH: [[22, 22]], 'Nginx Full': [[80, 80], [443, 443]], 'Nginx HTTP': [[80, 80]], 'Nginx HTTPS': [[443, 443]] };
  return out.split('\n').flatMap((l) => {
    const m = /^(.+?)(?: \(v6\))?\s+ALLOW(?: IN)?\s+(?:Anywhere)/.exec(l.trim());
    if (!m) return [];
    if (NAMES[m[1]]) return NAMES[m[1]];
    return /^[\d:,]+(\/tcp)?$/.test(m[1]) ? m[1].replace('/tcp', '').split(',').map((x) => { const [a, b = a] = x.split(':').map(Number); return [a, b]; }) : [];
  });
}
const isAllowed = (ranges, port) => ranges.some(([a, b]) => port >= a && port <= b);

/** Which version of Ubuntu this is, and what is installed on it. */
async function about() {
  const release = await readFile('/etc/os-release', 'utf8').catch(() => '');
  const version = async (cmd, args, re) => { const r = await run(cmd, args, { allowFail: true }); return re.exec(`${r.out}\n${r.err}`)?.[1] ?? ''; };
  const [virt, nginx, git, cert, pg, my, python] = await Promise.all([
    version('systemd-detect-virt', [], /^([a-z][\w-]*)/m), version('nginx', ['-v'], /nginx\/([\d.]+)/), version('git', ['--version'], /version ([\d.]+)/), version('certbot', ['--version'], /certbot ([\d.]+)/),
    version('psql', ['--version'], /\) ([\d.]+)/), version('mysql', ['--version'], /(\d+\.\d+\.\d+)/), version('python3', ['--version'], /Python ([\d.]+)/)]);
  return {
    system: /^PRETTY_NAME="?([^"\n]+)/m.exec(release)?.[1] ?? `${os.type()} ${os.release()}`, kernel: os.release(), arch: os.arch(),
    cpu: os.cpus()[0]?.model.trim() ?? '', virt: virt === 'none' ? '' : virt, zone: Intl.DateTimeFormat().resolvedOptions().timeZone, rebootNeeded: existsSync('/var/run/reboot-required'),
    versions: Object.entries({ 'Node.js': process.version.slice(1), Python: python, Nginx: nginx, PostgreSQL: pg, MySQL: my, Git: git, Certbot: cert }).filter(([, v]) => v),
  };
}

async function listening() {
  const r = await run('ss', ['-Hltnp'], { allowFail: true });
  const seen = new Map();
  for (const l of r.out.split('\n')) {
    const addr = l.trim().split(/\s+/)[3];
    if (!addr) continue;
    const at = addr.lastIndexOf(':'), host = addr.slice(0, at), port = Number(addr.slice(at + 1));
    const local = /^(127\.|\[::1\])/.test(host);
    const prev = seen.get(port);
    const name = l.match(/\(\("([^"]+)"/)?.[1]?.replace(/^MainThread$/, 'node'); // newer Node.js versions name themselves this way
    seen.set(port, { port, program: name ?? prev?.program ?? '', public: !local || !!prev?.public });
  }
  return [...seen.values()].sort((a, b) => a.port - b.port);
}

export async function serverInfo() {
  const [info, disk, mem, ports, pm2, ufw, ...services] = await Promise.all([
    about(), statfs(existsSync('/') ? '/' : '.'), memory(), listening(), pm2List(), run('ufw', ['status'], { allowFail: true }),
    ...[['nginx', ['nginx']], ['PostgreSQL', ['postgresql']], ['MySQL', ['mysql', 'mariadb']]].map(async ([name, units]) => {
      for (const u of units) {
        const r = await run('systemctl', ['show', u, '-p', 'LoadState,ActiveState'], { allowFail: true });
        if (/LoadState=loaded/.test(r.out)) return { name, unit: u, active: /ActiveState=active/.test(r.out) };
      }
      return null;
    }),
  ]);
  const allowed = allowedPorts(ufw.out), keep = await protectedPorts(ports);
  return {
    about: info,
    hostname: os.hostname(), uptime: os.uptime(), cores: os.cpus().length, load: os.loadavg()[0], memory: mem,
    disk: { total: disk.blocks * disk.bsize, used: (disk.blocks - disk.bfree) * disk.bsize },
    ports: ports.map((p) => ({ ...p, allowed: isAllowed(allowed, p.port), fixed: keep.has(p.port), service: serviceOn(p.port) })),
    openUnused: [...new Set(allowed.filter(([a, b]) => a === b).map(([a]) => a))].filter((n) => !keep.has(n) && !ports.some((p) => p.port === n)).sort((a, b) => a - b),
    pm2, services: services.filter(Boolean), node: process.version, version: cfg.version,
    firewall: ufw.code === 127 ? 'missing' : /Status: active/.test(ufw.out) ? 'on' : 'off',
  };
}

export async function restartUnit(unit) {
  if (!['nginx', 'postgresql', 'mysql', 'mariadb'].includes(unit)) fail('Unknown service.');
  if (unit === 'nginx') await run('nginx', ['-t']);
  await run('systemctl', ['restart', unit]);
}

const serviceOn = (port) => {
  for (const p of state.projects) for (const s of p.services) if (s.port === port) return { project: p.id, id: s.id, name: `${p.name} / ${s.name}` };
  return null;
};
/** Closing one of these could lock the administrator out or take every site offline. */
async function protectedPorts(ports) {
  const sshd = await run('sshd', ['-T'], { allowFail: true });
  return new Set([22, ...[...sshd.out.matchAll(/^port (\d+)$/gm)].map((m) => Number(m[1])), ...ports.filter((p) => p.public && /sshd/.test(p.program)).map((p) => p.port), 80, 443, cfg.port]);
}
export async function setPort({ port, open }) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) fail('Port must be a number from 1 to 65535.');
  if (!/Status: active/.test((await run('ufw', ['status'], { allowFail: true })).out)) fail('Turn on the firewall first.');
  if (open) { await run('ufw', ['allow', `${n}/tcp`]); return; }
  if ((await protectedPorts(await listening())).has(n)) fail('This port keeps the server reachable, so it stays open.');
  await run('ufw', ['delete', 'allow', `${n}/tcp`], { allowFail: true });
  await run('ufw', ['delete', 'allow', String(n)], { allowFail: true });
  if (isAllowed(allowedPorts((await run('ufw', ['status'], { allowFail: true })).out), n)) fail('Another firewall rule still opens this port, for example a range. Check "ufw status" on the server.');
}

/** Turns the firewall on, always keeping SSH, web traffic and this panel reachable. */
export async function enableFirewall() {
  for (const port of await protectedPorts(await listening())) await run('ufw', ['allow', `${port}/tcp`]);
  await run('ufw', ['--force', 'enable']);
}
