// What the Server page shows: load, disk, system services, apps run by PM2 outside Deckhand, and the firewall.
import os from 'node:os';
import { statfs, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { cfg } from './config.js';
import { run } from './sys.js';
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
  const [disk, mem, ports, pm2, ufw, ...services] = await Promise.all([
    statfs(existsSync('/') ? '/' : '.'), memory(), listening(), pm2List(), run('ufw', ['status'], { allowFail: true }),
    ...[['nginx', ['nginx']], ['PostgreSQL', ['postgresql']], ['MySQL', ['mysql', 'mariadb']]].map(async ([name, units]) => {
      for (const u of units) {
        const r = await run('systemctl', ['show', u, '-p', 'LoadState,ActiveState'], { allowFail: true });
        if (/LoadState=loaded/.test(r.out)) return { name, unit: u, active: /ActiveState=active/.test(r.out) };
      }
      return null;
    }),
  ]);
  return {
    hostname: os.hostname(), uptime: os.uptime(), cores: os.cpus().length, load: os.loadavg()[0], memory: mem,
    disk: { total: disk.blocks * disk.bsize, used: (disk.blocks - disk.bfree) * disk.bsize },
    ports, pm2, services: services.filter(Boolean), node: process.version, version: cfg.version,
    firewall: ufw.code === 127 ? 'missing' : /Status: active/.test(ufw.out) ? 'on' : 'off',
  };
}

export async function restartUnit(unit) {
  if (!['nginx', 'postgresql', 'mysql', 'mariadb'].includes(unit)) fail('Unknown service.');
  if (unit === 'nginx') await run('nginx', ['-t']);
  await run('systemctl', ['restart', unit]);
}

/** Turns the firewall on, always keeping SSH, web traffic and this panel reachable. */
export async function enableFirewall() {
  const sshd = await run('sshd', ['-T'], { allowFail: true });
  const ssh = new Set([22, ...[...sshd.out.matchAll(/^port (\d+)$/gm)].map((m) => Number(m[1]))]);
  for (const p of await listening()) if (p.public && /sshd/.test(p.program)) ssh.add(p.port);
  for (const port of [...ssh, 80, 443, cfg.port]) await run('ufw', ['allow', `${port}/tcp`]);
  await run('ufw', ['--force', 'enable']);
}
