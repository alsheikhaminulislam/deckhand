// Stands in for Linux commands so the panel can be tried and tested on any computer. Used by demo mode and unit tests.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const calls = [];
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
    if (args[0] === 'reset') { for (const d of ['backend', 'frontend', 'web']) mkdirSync(join(o.cwd, d), { recursive: true }); writeFileSync(join(o.cwd, 'frontend/index.html'), '<h1>hi</h1>'); return 'HEAD is now at aaaaaaa Add customer search\n'; }
    if (args[0] === 'log' && args.at(-1) === 'HEAD..@{u}') return 'b1b1b1b\tFaster deploy page\nc2c2c2c\tAdd a dark logo\n';
    if (args[0] === 'remote' && args[1] === 'get-url') return '';
    if (args[0] === 'rev-parse') return `${A}\n`;
    if (args[0] === 'log') return 'aaaaaaa\nAdd customer search\n';
    if (args[0] === 'ls-tree' && args[1] !== '--name-only') return ['backend', 'frontend', 'web'].map((d) => `040000 tree ${A}\t${d}`).join('\n') + '\n';
    if (args[0] === 'ls-tree') { const d = args[2].split(':')[1]; return { backend: 'package.json\nsrc\n', frontend: 'index.html\nassets\n', web: 'package.json\nindex.html\n' }[d] ?? 'README.md\n'; }
    if (args[0] === 'show') return JSON.stringify(PKG[args[1].split(':')[1].split('/')[0]] ?? {});
    return '';
  }
  if (cmd === 'systemctl') {
    const unit = args.find((x) => x.startsWith('deckhand-app-'));
    if (['restart', 'enable'].includes(args[0])) started.add(unit);
    if (args[0] === 'disable') started.delete(unit);
    if (args[1] === 'deckhand-update') return [3, 'inactive\n'];
    if (args[0] === 'is-active') return args[1] === 'mysql' || args[1] === 'mariadb' ? [3, 'inactive\n'] : 'active\n';
    if (args[0] === 'show') return unit ? `LoadState=loaded\nActiveState=${started.has(unit) ? 'active' : 'inactive'}\nSubState=running\nNRestarts=0\nMemoryCurrent=73400320\n` : `LoadState=${/mysql|mariadb/.test(a) ? 'not-found' : 'loaded'}\nActiveState=active\n`;
    return '';
  }
  if (cmd === '/bin/sh') return a.includes('postgresql') ? '/usr/lib/postgresql/16/bin/postgres\n' : [1, ''];
  if (cmd === 'psql') {
    const q = o.input;
    if (q.includes('FROM pg_database')) return 'datname,owner,size\n' + dbs.map((d) => d.join(',')).join('\n') + '\n';
    const made = q.match(/CREATE DATABASE "(\w+)"/); if (made) { dbs.push([made[1], made[1], '7500000']); return ''; }
    const gone = q.match(/DROP DATABASE "(\w+)"/); if (gone) { dbs = dbs.filter((d) => d[0] !== gone[1]); return ''; }
    if (q.includes('FROM pg_class')) return 'nspname,relname,n,size\npublic,customers,1204,212992\npublic,orders,8811,1540096\n';
    if (q.includes('information_schema.columns')) return 'n,t,i,d\nid,bigint,NO,nextval(\'customers_id_seq\'::regclass)\nname,text,NO,NULL\ncity,text,YES,NULL\n';
    if (/^\s*select/i.test(q)) return 'id,name,city\n1,"Ada, Ltd",Dhaka\n2,Example Traders,Sylhet\n';
    return '';
  }
  if (cmd === 'pg_dump') { writeFileSync(o.stdoutFd, 'demo backup'); return ''; }
  if (cmd === 'journalctl') return '2027-01-01T10:00:01 node[812]: Listening on port 4000\n2027-01-01T10:00:09 node[812]: GET /api/health 200\n';
  if (cmd === 'ss') return ['0.0.0.0:22 sshd', '0.0.0.0:80 nginx', '0.0.0.0:443 nginx', '127.0.0.1:5432 postgres', '*:5000 node', '*:8787 node'].map((x) => { const [addr, p] = x.split(' '); return `LISTEN 0 511 ${addr} *:* users:(("${p}",pid=1,fd=3))`; }).join('\n');
  if (cmd === 'ufw') return 'Status: active\n';
  if (cmd === 'pm2' && args[0] === 'jlist') return JSON.stringify([{ pm_id: 0, name: 'older-api', monit: { memory: 88080384 }, pm2_env: { status: 'online', restart_time: 2, pm_cwd: '/var/www/older/backend' } }]);
  return '';
}

export async function run(cmd, args = [], o = {}) {
  calls.push({ cmd, args, user: o.user, input: o.input, cwd: o.cwd, env: o.env });
  if (cmd === 'script') {
    o.onData?.('Owner name: ');
    const text = await new Promise((ok) => { o.onStart?.({ write: ok, kill: () => ok('') }); });
    o.onData?.(`${text.trim()}\nOwner created.\n`);
    return { code: 0, out: '', err: '' };
  }
  const r = answer(cmd, args, o), [code, out] = Array.isArray(r) ? r : [0, r];
  if (out) o.onData?.(out);
  if (cmd === 'journalctl' && args.includes('-f')) await new Promise((ok) => o.signal?.addEventListener('abort', ok));
  if (code && !o.allowFail) throw Object.assign(new Error(`${cmd} failed`), { status: 500 });
  return { code, out, err: '' };
}
