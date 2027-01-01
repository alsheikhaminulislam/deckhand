// Stands in for Linux commands so the panel can be tried and tested on any computer. Used by demo mode and unit tests.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const calls = [];
export const fake = { remote: 'a'.repeat(40), rules: new Set(['22/tcp', '80/tcp', '443/tcp', '8787/tcp', '3000/tcp']) };
const A = 'a'.repeat(40), started = new Set();
const PKG = { backend: { scripts: { start: 'node src/server.js', migrate: 'node migrate.js' }, dependencies: { express: '5' } }, web: { scripts: { build: 'vite build' }, devDependencies: { vite: '7' } } };
let dbs = [['shop', 'shop', '8400000'], ['legacy', 'olduser', '52000000']];

function answer(cmd, args, o) {
  const a = args.join(' ');
  if (cmd === 'id') return [1, ''];
  if (cmd === 'cat') return 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoKeyDemoKeyDemoKeyDemoKeyDemoKey00 deckhand-demo\n';
  if (cmd === 'install' && args[0] === '-d') { for (const d of args.slice(args.indexOf("-g") + 2)) mkdirSync(d, { recursive: true }); return ''; }
  if (cmd === 'git') {
    if (args[0] === 'init') mkdirSync(join(o.cwd, '.git'), { recursive: true });
    if (args[0] === 'reset') { for (const d of ['backend', 'frontend', 'web', 'stats']) mkdirSync(join(o.cwd, d), { recursive: true }); writeFileSync(join(o.cwd, 'frontend/index.html'), '<h1>hi</h1>'); writeFileSync(join(o.cwd, 'stats/requirements.txt'), 'fastapi\n'); return 'HEAD is now at aaaaaaa Add customer search\n'; }
    if (args[0] === 'rev-list') return '23\n';
    if (args[0] === 'ls-remote') return `${fake.remote}\trefs/heads/main\n`;
    if (args[0] === 'log' && args[1].includes('%ct')) return 'd4d4d4d\t1798700000\tNew look and a real terminal\ne5e5e5e\t1798600000\tPick the time of each backup\n';
    if (args[0] === 'log' && args.at(-1) === 'HEAD..@{u}') return 'b1b1b1b\tFaster deploy page\nc2c2c2c\tAdd a dark logo\n';
    if (args[0] === 'remote' && args[1] === 'get-url') return '';
    if (args[0] === 'rev-parse') return `${A}\n`;
    if (args[0] === 'log') return 'aaaaaaa\nAdd customer search\n';
    if (args[0] === 'ls-tree') return 'README.md\nbackend/package.json\nbackend/src/server.js\nfrontend/index.html\nfrontend/assets/app.js\nfrontend/help/index.html\nweb/package.json\nweb/index.html\nstats/requirements.txt\nstats/main.py\n';
    if (args[0] === 'show' && args[1].endsWith('stats/requirements.txt')) return 'fastapi\n';
    if (args[0] === 'show' && args[1].endsWith('stats/main.py')) return 'from fastapi import FastAPI\napp = FastAPI()\n';
    if (args[0] === 'show') return JSON.stringify(PKG[args[1].split(':')[1].split('/')[0]] ?? {});
    return '';
  }
  if (cmd === 'systemctl') {
    const unit = args.find((x) => x.startsWith('deckhand-app-'));
    if (['start', 'restart', 'enable'].includes(args[0])) started.add(unit);
    if (args[0] === 'disable') started.delete(unit);
    if (args[1] === 'deckhand-update') return [3, 'inactive\n'];
    if (args[0] === 'is-active') return args[1] === 'mysql' || args[1] === 'mariadb' ? [3, 'inactive\n'] : 'active\n';
    if (args[0] === 'show') return unit ? `LoadState=loaded\nActiveState=${started.has(unit) ? 'active' : 'inactive'}\nSubState=running\nNRestarts=0\nMemoryCurrent=73400320\n` : `LoadState=${/mysql|mariadb/.test(a) ? 'not-found' : 'loaded'}\nActiveState=active\n`;
    return '';
  }
  if (cmd === 'curl') {
    const url = args.at(-1), file = args[args.indexOf('-o') + 1];
    if (args.includes('-o')) { writeFileSync(file, 'pretend download'); return ''; }
    if (url.endsWith('index.json')) return JSON.stringify([['v27.0.0-alpha.1', false], ['v26.15.1', 'Lithium'], ['v25.9.0', false], ['v24.24.0', 'Krypton'], ['v24.1.0', false], ['v22.24.0', 'Jod'], ['v20.20.2', 'Iron']].map(([version, lts]) => ({ version, lts, date: '2026-12-07', files: ['linux-x64', 'linux-arm64'] })));
    return ['x64', 'arm64'].map((x) => `${fake.badSum ? '0'.repeat(64) : createHash('sha256').update('pretend download').digest('hex')}  node-${url.split('/').at(-2)}-linux-${x}.tar.gz`).join('\n');
  }
  if (/uv[\\/]bin[\\/]uv$/.test(cmd)) { mkdirSync(join(o.cwd, `cpython-${a.split(' ')[2]}.16-linux-x86_64-gnu/bin`), { recursive: true }); return 'Installed Python\n'; }
  if (cmd === 'node') return 'v24.24.0\n';
  if (cmd === '/bin/sh') return a.includes('postgresql') ? '/usr/lib/postgresql/16/bin/postgres\n' : [1, ''];
  if (cmd === 'python3') return 'Python 3.10.12\n';
  if (cmd === 'psql' && args[0] === '--version') return 'psql (PostgreSQL) 14.15 (Ubuntu 14.15-0ubuntu0.22.04.1)\n';
  if (cmd === 'psql') {
    const q = o.input;
    if (q.includes('FROM pg_database')) return 'datname,owner,size\n' + dbs.map((d) => d.join(',')).join('\n') + '\n';
    const made = q.match(/CREATE DATABASE "(\w+)"/); if (made) { dbs.push([made[1], made[1], '7500000']); return ''; }
    const gone = q.match(/DROP DATABASE "(\w+)"/); if (gone) { dbs = dbs.filter((d) => d[0] !== gone[1]); return ''; }
    if (q.includes('server_version')) return 'server_version\n14.15 (Ubuntu 14.15-0ubuntu0.22.04.1)\n';
    if (q.includes('pg_roles')) return '?column?\n';
    if (q.includes('FROM pg_class')) return 'nspname,relname,n,size\npublic,customers,1204,212992\npublic,orders,8811,1540096\n';
    if (q.includes('FROM pg_attribute')) return 'n,t,r,d,pk,a\nid,bigint,t,nextval(\'customers_id_seq\'::regclass),t,auto\nname,text,t,,f,\ncity,text,f,,f,\n';
    if (q.includes('information_schema.columns')) return 's,t,c\npublic,customers,id\npublic,customers,name\npublic,customers,city\npublic,orders,id\npublic,orders,status\npublic,orders,created_at\n';
    if (q.startsWith('SELECT to_json')) return 'j\n"[""1"",""Ada, Ltd"",""Dhaka""]"\n"[""2"",""Example Traders"",null]"\n';
    if (q.startsWith('WITH x AS')) return 'n\n1\n';
    if (/^\s*select/i.test(q)) return 'id,name,city\n1,"Ada, Ltd",Dhaka\n2,Example Traders,Sylhet\n';
    return '';
  }
  if (cmd === 'pg_dump') { writeFileSync(o.stdoutFd, 'demo backup'); return ''; }
  if (cmd === 'journalctl') return '2027-01-01T10:00:01 node[812]: Listening on port 4000\n2027-01-01T10:00:09 node[812]: GET /api/health 200\n';
  if (cmd === 'ss') return ['0.0.0.0:22 sshd', '0.0.0.0:80 nginx', '0.0.0.0:443 nginx', '127.0.0.1:5432 postgres', '*:5000 node', '*:8787 node'].map((x) => { const [addr, p] = x.split(' '); return `LISTEN 0 511 ${addr} *:* users:(("${p}",pid=1,fd=3))`; }).join('\n');
  if (cmd === 'ufw') { if (args[0] === 'allow') fake.rules.add(args[1]); if (args[0] === 'delete') fake.rules.delete(args[2]); return `Status: active\n\n${[...fake.rules].map((r) => `${r}                     ALLOW       Anywhere\n${r} (v6)                ALLOW       Anywhere (v6)\n`).join('')}`; }
  if (cmd === 'systemd-detect-virt') return 'kvm\n';
  if (cmd === 'nginx' && args[0] === '-v') return 'nginx version: nginx/1.18.0 (Ubuntu)\n';
  if (cmd === 'pm2' && args[0] === 'jlist') return JSON.stringify([{ pm_id: 0, name: 'older-api', monit: { memory: 88080384 }, pm2_env: { status: 'online', restart_time: 2, pm_cwd: '/var/www/older/backend' } }]);
  return '';
}

export async function run(cmd, args = [], o = {}) {
  calls.push({ cmd, args, user: o.user, input: o.input, cwd: o.cwd, env: o.env });
  if (cmd === 'script') {
    // A tiny pretend shell: it repeats what is typed and answers each line.
    const prompt = `\x1b[1;32m${o.user ?? 'root'}@demo\x1b[0m:\x1b[1;34m~\x1b[0m# `;
    o.onData('\x1b]7777;/dev/pts/7\x07' + prompt);
    let line = '';
    await new Promise((end) => o.onStart({ kill: end, write: (t) => {
      for (const ch of t) {
        if (ch === '\r') { const c = line.trim(); line = ''; if (c === 'exit') return end(); o.onData(`\r\n${c ? `(demo) ran: ${c}\r\n` : ''}${prompt}`); }
        else if (ch === '\x7f') { if (line) { line = line.slice(0, -1); o.onData('\b \b'); } } else { line += ch; o.onData(ch); }
      }
    } }));
    return { code: 0, out: '', err: '' };
  }
  const r = answer(cmd, args, o), [code, out] = Array.isArray(r) ? r : [0, r];
  if (out) o.onData?.(out);
  if (cmd === 'journalctl' && args.includes('-f')) await new Promise((ok) => o.signal?.addEventListener('abort', ok));
  if (code && !o.allowFail) throw Object.assign(new Error(`${cmd} failed`), { status: 500 });
  return { code, out, err: '' };
}
