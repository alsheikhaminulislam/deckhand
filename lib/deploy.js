// Projects on disk and the deploy pipeline. Everything that touches repository files or runs repository
// code does so as the project's own unprivileged Linux account, never as root.
import { createHash } from 'node:crypto';
import { readFile, rm, mkdir, writeFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { cfg } from './config.js';
import { run, writeRootFile } from './sys.js';
import { state, save } from './store.js';
import { startJob } from './jobs.js';
import { envVars, systemdEnv, fail, sleep, randomHex } from './util.js';
import { explain } from './explain.js';
import { PY_FILES, ACTIVATE, hasPython, suggestPython, pythonInstall, preparePython } from './python.js';
import { chosen, useRuntimes } from './runtimes.js';
import { applySite, removeSite, issueCert, deleteCert, webGroup } from './nginx.js';

export const userOf = (p) => `dh-${p.id}`;
export const appDir = (p) => join(cfg.appsDir, p.id);
export const repoDir = (p) => join(appDir(p), 'repo');
const homeDir = (p) => join(appDir(p), 'home');
export const serviceDir = (p, s) => join(repoDir(p), s.dir);
export const keyOf = (p, s) => `${p.id}.${s.id}`;
export const unitOf = (p, s) => `deckhand-app-${keyOf(p, s)}.service`;
const envFile = (p, s) => join(cfg.etcDir, 'env', `${keyOf(p, s)}.env`);
const runFile = (p, s) => join(cfg.etcDir, 'run', `${keyOf(p, s)}.sh`);
const logFile = (id) => join(cfg.dataDir, 'logs', `${id}.log`);

const baseEnv = (p) => ({ HOME: homeDir(p), USER: userOf(p), GIT_TERMINAL_PROMPT: '0', npm_config_update_notifier: 'false', npm_config_fund: 'false', PYTHONUNBUFFERED: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1' });

/** Variables for a service. PORT comes last so the panel's port always wins. */
export function serviceEnv(s, { install = false } = {}) {
  const vars = { ...(s.type === 'app' && !install ? { NODE_ENV: 'production' } : {}), ...envVars(s.env) };
  if (install) delete vars.NODE_ENV; // otherwise npm skips the dev packages that builds need
  if (s.type === 'app') vars.PORT = String(s.port);
  return vars;
}

/** Runs a shell command as the project's account, inside the service's folder. */
export const shell = (p, s, command, opts = {}) => run('/bin/bash', ['-ec', `${useRuntimes(s)}${ACTIVATE}\n${command}`], {
  user: userOf(p), cwd: s ? serviceDir(p, s) : repoDir(p), ...opts, env: { ...baseEnv(p), ...(s ? serviceEnv(s, opts) : {}), ...opts.env },
});

const git = (p, args, opts = {}) => run('git', args, {
  user: userOf(p), cwd: repoDir(p), timeout: 10 * 60_000, ...opts,
  env: { ...baseEnv(p), GIT_SSH_COMMAND: `ssh -i ${join(homeDir(p), '.ssh/id_ed25519')} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new` },
});

// ---------- creating and removing ----------

export async function createProjectFiles(p) {
  const user = userOf(p), dir = appDir(p);
  if ((await run('id', ['-u', user], { allowFail: true })).code === 0) fail(`The server already has an account called ${user}. Choose another project name.`);
  await mkdir(cfg.appsDir, { recursive: true, mode: 0o755 });
  await run('useradd', ['--system', '--user-group', '--no-create-home', '--home-dir', homeDir(p), '--shell', '/usr/sbin/nologin', user]);
  // Owner: the project's account. Group: Nginx, so it can read static files. Nobody else gets in.
  await run('install', ['-d', '-m', '750', '-o', user, '-g', await webGroup(), dir]);
  await run('install', ['-d', '-m', '700', '-o', user, '-g', user, homeDir(p), join(homeDir(p), '.ssh')]);
  await run('install', ['-d', '-m', '755', '-o', user, '-g', user, repoDir(p)]);
  const key = join(homeDir(p), '.ssh/id_ed25519');
  await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `deckhand-${p.id}`, '-f', key], { user });
  p.publicKey = (await run('cat', [`${key}.pub`], { user })).out.trim();
}

export async function removeService(p, s) {
  await run('systemctl', ['disable', '--now', unitOf(p, s)], { allowFail: true });
  for (const f of [join(cfg.systemdDir, unitOf(p, s)), envFile(p, s), runFile(p, s)]) await rm(f, { force: true });
  await run('systemctl', ['daemon-reload'], { allowFail: true });
  await removeSite(keyOf(p, s));
  if (s.ssl) await deleteCert(s.ssl.name);
}

export async function removeProjectFiles(p) {
  for (const s of p.services) await removeService(p, s);
  await run('pkill', ['-KILL', '-u', userOf(p)], { allowFail: true });
  await rm(appDir(p), { recursive: true, force: true });
  await run('userdel', [userOf(p)], { allowFail: true });
  for (const d of p.deployments) await rm(logFile(d.id), { force: true });
}

// ---------- code ----------

async function fetchCode(p, write) {
  if (!existsSync(join(repoDir(p), '.git'))) {
    await git(p, ['init', '-q']);
    await git(p, ['remote', 'add', 'origin', p.repo.url]);
  }
  await git(p, ['remote', 'set-url', 'origin', p.repo.url]);
  try {
    await git(p, ['fetch', '--prune', 'origin', `+refs/heads/${p.branch}:refs/remotes/origin/${p.branch}`], { onData: write });
  } catch (e) {
    if (/Permission denied|could not read Username|Repository not found|not found/i.test(e.message)) { p.repoOk = false; save(); }
    if (/Permission denied|could not read Username|Repository not found|not found/i.test(e.message)) {
      fail(`${e.message}\n\nGitHub did not let this server read the repository. If it is private, add the project's deploy key (Options, GitHub access) to the repository.`);
    }
    if (/couldn't find remote ref/i.test(e.message)) fail(`The repository has no branch called "${p.branch}".`);
    throw e;
  }
  p.repoOk = true;
  p.seenCommit = (await git(p, ['rev-parse', '--verify', `origin/${p.branch}`])).out.trim();
  save();
}

async function checkout(p, sha, write) {
  // Files in the main folder always come along; other folders only when a service uses them.
  const dirs = [...new Set(p.services.map((s) => s.dir))];
  if (p.onlyServiceFolders && dirs.length && !dirs.includes('')) await git(p, ['sparse-checkout', 'set', '--cone', ...dirs]);
  else if (p.sparse) await git(p, ['sparse-checkout', 'disable']);
  p.sparse = !!(p.onlyServiceFolders && dirs.length && !dirs.includes(''));
  await git(p, ['reset', '--hard', sha], { onData: write });
  if (existsSync(join(repoDir(p), '.gitmodules'))) await git(p, ['submodule', 'update', '--init', '--recursive'], { onData: write });
}

const head = async (p) => { const r = await git(p, ['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true }); return r.code === 0 ? r.out.trim() : null; };

/** Downloads the code and suggests services based on what each folder contains. */
export async function scan(p) {
  if (busy.has(p.id)) fail('A deploy is running. Try again when it finishes.');
  busy.add(p.id);
  try {
    await fetchCode(p);
    if (!(await head(p))) await checkout(p, `origin/${p.branch}`);
  } finally { release(p); }
  const ref = `origin/${p.branch}`;
  const show = async (path) => (await git(p, ['show', `${ref}:${path}`])).out;
  const folders = new Map([['', []]]), paths = (await git(p, ['ls-tree', '-r', '--name-only', ref])).out.split('\n').filter(Boolean);
  for (const path of paths) {
    const parts = path.split('/'), file = parts.pop();
    if (parts.length > 3 || parts.some((x) => !/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(x) || /^(node_modules|vendor|test|tests|examples?)$/.test(x))) continue;
    for (let i = 1; i <= parts.length; i++) if (!folders.has(parts.slice(0, i).join('/'))) folders.set(parts.slice(0, i).join('/'), []);
    folders.get(parts.join('/')).push(file);
  }
  const found = [];
  for (const [dir, files] of [...folders].sort(([x], [y]) => x.split('/').length - y.split('/').length || x.localeCompare(y)).slice(0, 300)) {
    if (found.some((f) => f.dir && dir.startsWith(`${f.dir}/`))) continue; // already part of a recognised folder
    const pkg = files.includes('package.json') ? await show(dir ? `${dir}/package.json` : 'package.json').then(JSON.parse).catch(() => null) : null;
    const below = dir ? `${dir}/` : '';
    const py = hasPython(files) ? await suggestPython(paths.filter((x) => x.startsWith(below)).map((x) => x.slice(below.length)), (f) => show(below + f)) : null;
    const s = suggest(dir, files, pkg, py);
    if (s) found.push(s);
  }
  return { found, folders: [...folders.keys()].filter(Boolean).slice(0, 300) };
}

export function suggest(dir, files, pkg, py) {
  const base = { dir, name: dir.split('/').pop().slice(0, 20) || 'web', install: '', build: '', release: '', start: '', publishDir: '', spa: true };
  // A package.json next to manage.py only builds the styles of a Django site.
  if (pkg && !(py && files.includes('manage.py'))) {
    const scripts = pkg.scripts ?? {}, deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (deps.next) return { ...base, type: 'app', label: 'Next.js app', build: 'npm run build', start: 'npm start' };
    const release = scripts.migrate ? 'npm run migrate' : '';
    const build = scripts.build ? 'npm run build' : '';
    if (scripts.build && (deps.vite || deps['react-scripts'] || deps['@angular/core'] || deps.astro) && !deps.express && !deps.fastify) {
      return { ...base, type: 'static', label: 'Web app that needs building', build, publishDir: deps['react-scripts'] ? 'build' : 'dist' };
    }
    if (scripts.start) return { ...base, type: 'app', label: 'Node.js app', build, release, start: 'npm start' };
    if (typeof pkg.main === 'string' && /^[\w./-]+$/.test(pkg.main)) return { ...base, type: 'app', label: 'Node.js app', build, release, start: `node ${pkg.main}` };
    if (!py) return null;
  }
  if (py) return { ...base, type: 'app', ...py };
  if (files.includes('index.html')) return { ...base, type: 'static', label: 'Ready-made web pages' };
  return null;
}

// ---------- running ----------

export function installCommand(s, dir) {
  if (s.install) return s.install;
  const has = (f) => existsSync(join(dir, f));
  const python = isPython(s, dir), parts = [];
  if (has('package.json') && (python ? JS.test(s.build) : s.type === 'app' || s.build)) {
    parts.push(has('pnpm-lock.yaml') ? 'npx --yes pnpm install --frozen-lockfile' : has('yarn.lock') ? 'npx --yes yarn install --frozen-lockfile' : has('package-lock.json') ? 'npm ci' : 'npm install');
  }
  if (python) parts.push(pythonInstall(has, s.start));
  return parts.filter(Boolean).join(' && ');
}
const JS = /(^|[\s;&])(npm|npx|node|yarn|pnpm|bun)\b/;
/** A folder can hold both kinds. Then the start command tells which one this service is. */
const isPython = (s, dir) => s.type === 'app' && !JS.test(s.start) && (PY_FILES.some((f) => existsSync(join(dir, f))) || /(^|[\s;&/])(python3?|pip|gunicorn|uvicorn)\b/.test(`${s.start} ${s.install}`));

export const usesPython = (p, s) => isPython(s, serviceDir(p, s));

/** Changes whenever the dependencies or the install command change, so unchanged libraries are not reinstalled. */
async function dependencyHash(p, s, command) {
  const h = createHash('sha256').update(command);
  // Libraries are built for one version, so another version needs them again.
  if (s.run.node) h.update(`\0node ${s.run.node.line}`);
  if (s.run.python) h.update(`\0python ${s.run.python.dir}`);
  for (const d of new Set([serviceDir(p, s), repoDir(p)])) {
    for (const f of ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', ...PY_FILES]) {
      h.update(`\0${f}\0`).update(await readFile(join(d, f)).catch(() => ''));
    }
  }
  return h.digest('hex');
}

export async function writeServiceFiles(p, s) {
  const dir = serviceDir(p, s), user = userOf(p);
  if (!existsSync(dir)) fail(`The folder "${s.dir}" does not exist in the repository.`);
  // The .env file holds exactly what was typed. Written as the project's account, so a symlink
  // planted in a repository cannot redirect the write to a system file.
  if (s.env.trim() || s.wroteEnv) {
    await run('/bin/bash', ['-ec', 'umask 077; rm -f .env; cat > .env'], { user, cwd: dir, input: s.env.trim() ? `${s.env.trimEnd()}\n` : '' });
    s.wroteEnv = true;
  }
  if (s.type !== 'app') return;
  await mkdir(join(cfg.etcDir, 'env'), { recursive: true, mode: 0o700 });
  await writeRootFile(envFile(p, s), systemdEnv({ ...baseEnv(p), ...serviceEnv(s) }), 0o600);
  await writeRootFile(runFile(p, s), `#!/bin/bash\n${useRuntimes(s)}${ACTIVATE}\n${s.start}\n`, 0o640);
  await run('chown', [`root:${user}`, runFile(p, s)]);
  await writeRootFile(join(cfg.systemdDir, unitOf(p, s)), `# Written by DeckPanel.
[Unit]
Description=DeckPanel: ${p.id} / ${s.id}
After=network-online.target postgresql.service mysql.service mariadb.service
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
User=${user}
Group=${user}
WorkingDirectory=${dir}
EnvironmentFile=${envFile(p, s)}
ExecStart=/bin/bash ${runFile(p, s)}
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
`);
  await run('systemctl', ['daemon-reload']);
  await run('systemctl', ['enable', unitOf(p, s)]);
}

const portOpen = (port) => new Promise((ok) => {
  const c = connect({ host: '127.0.0.1', port, timeout: 1000 });
  const end = (v) => { c.destroy(); ok(v); };
  c.on('connect', () => end(true)).on('error', () => end(false)).on('timeout', () => end(false));
});

export async function unitStatus(p, s) {
  const r = await run('systemctl', ['show', unitOf(p, s), '-p', 'LoadState,ActiveState,SubState,NRestarts,MemoryCurrent,ActiveEnterTimestamp'], { allowFail: true });
  const v = Object.fromEntries(r.out.split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  return {
    installed: v.LoadState === 'loaded', active: v.ActiveState === 'active',
    state: v.LoadState !== 'loaded' ? 'not deployed' : v.SubState === 'auto-restart' ? 'crashing' : v.ActiveState === 'active' ? 'running' : v.ActiveState === 'failed' ? 'failed' : v.ActiveState === 'inactive' ? 'stopped' : v.ActiveState,
    restarts: Number(v.NRestarts) || 0, memory: Number(v.MemoryCurrent) || 0, since: v.ActiveEnterTimestamp || '',
  };
}

/** Ports the programs of one service are listening on. */
async function ownPorts(p, s) {
  const group = (await run('systemctl', ['show', unitOf(p, s), '-p', 'ControlGroup', '--value'], { allowFail: true })).out.trim();
  if (!group) return [];
  const pids = new Set((await readFile(join('/sys/fs/cgroup', group, 'cgroup.procs'), 'utf8').catch(() => '')).split('\n').filter(Boolean));
  const ports = new Set();
  for (const l of (await run('ss', ['-Hltnp'], { allowFail: true })).out.split('\n')) {
    if ([...l.matchAll(/pid=(\d+)/g)].some((m) => pids.has(m[1]))) ports.add(Number(l.trim().split(/\s+/)[3].split(':').pop()));
  }
  return [...ports].filter((n) => n >= 1024);
}

async function startAndCheck(p, s, write) {
  const unit = unitOf(p, s), fake = !!process.env.DECKHAND_FAKE;
  // systemd keeps counting restarts from earlier crashes, which would make a healthy start look broken.
  await run('systemctl', ['stop', unit], { allowFail: true, timeout: 120_000 });
  await run('systemctl', ['reset-failed', unit], { allowFail: true });
  const since = Math.floor(Date.now() / 1000);
  await run('systemctl', ['start', unit]);
  const base = (await unitStatus(p, s)).restarts;
  let up = false, wrongPort = 0, st;
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(fake ? 0 : 1000);
    st = await unitStatus(p, s);
    up = fake || (s.worker ? i >= 5 && st.active : await portOpen(s.port));
    if (st.restarts - base > 2) break; // three crashes in a row: waiting longer does not help
    if (!up && i > 5 && i % 5 === 0) {
      const [other] = await ownPorts(p, s);
      if (other) { if (other === wrongPort) break; wrongPort = other; }
    }
  }
  // Up is not enough: it also has to stay up for a moment.
  const before = (await unitStatus(p, s)).restarts;
  await sleep(fake ? 0 : 4000);
  st = await unitStatus(p, s);
  const steady = st.active && st.restarts === before;
  if (s.worker && steady) return write(`${s.name} is running.\n`);
  if (up && steady) return write(`${s.name} is running on port ${s.port}.\n`);
  if (wrongPort && steady && !state.projects.some((x) => x.services.some((y) => y !== s && y.port === wrongPort))) {
    s.port = wrongPort; save();
    await writeServiceFiles(p, s);
    return write(`${s.name} always uses port ${wrongPort}, so DeckPanel now sends visitors there.\n`);
  }
  const logs = (await run('journalctl', ['-u', unit, '--since', `@${since}`, '-n', '60', '--no-pager', '-o', 'cat'], { allowFail: true })).out;
  write(`\nLast lines from ${s.name}:\n${logs}\n`);
  const why = explain(logs);
  return fail(!st.active || !steady
    ? `${s.name} stops right after it starts. ${why || 'The reason is usually in its last lines above.'}`
    : `${s.name} is running but does not answer on port ${s.port}. ${why || 'Make sure it listens on the PORT environment variable. If it is a bot or worker without a web address, tick that in Setup.'}`);
}

export const siteOf = (p, s) => ({
  key: keyOf(p, s), domains: s.domains, ssl: s.ssl, kind: s.type === 'app' ? 'proxy' : 'static', port: s.port, spa: s.spa, extra: s.nginxExtra,
  root: join(serviceDir(p, s), s.publishDir ?? '').replace(/\\/g, '/'),
});

// ---------- deploys ----------

const busy = new Set();
const queued = new Map();
export const isBusy = (p) => busy.has(p.id);
function release(p) {
  busy.delete(p.id);
  if (queued.delete(p.id) && state.projects.includes(p) && p.services.length && p.autoDeploy) deploy(p, { trigger: 'push' });
}

/** Starts a deploy. A push that arrives during a deploy is remembered and deployed right after it. */
export function deploy(p, { trigger = 'manual', sha = null, force = false } = {}) {
  if (busy.has(p.id)) {
    if (trigger !== 'push') fail('A deploy is already running for this project.');
    queued.set(p.id, true);
    return null;
  }
  if (!p.services.length) fail('Add a service first, so DeckPanel knows what to run.');
  busy.add(p.id);
  const record = { id: randomHex(8), status: 'running', trigger, startedAt: Date.now(), endedAt: null, commit: '', message: '', jobId: '' };
  p.deployments.unshift(record);
  for (const old of p.deployments.splice(25)) rm(logFile(old.id), { force: true }).catch(() => {});
  const job = startJob(`Deploy ${p.name}`, (j) => pipeline(p, record, j, { sha, force, trigger }));
  record.jobId = job.id;
  save();
  job.done.then(async () => {
    record.status = job.status; record.error = job.error ?? ''; record.endedAt = Date.now();
    save();
    await mkdir(join(cfg.dataDir, 'logs'), { recursive: true });
    await writeFile(logFile(record.id), job.log, { mode: 0o600 });
  }).catch((e) => console.error(e)).finally(() => release(p));
  return job;
}

async function pipeline(p, record, job, { sha, force, trigger }) {
  const { write, step } = job;
  const lastGood = p.deployments.find((d) => d !== record && d.status === 'success')?.commit;
  step(`Getting the latest code from ${p.branch}`);
  await fetchCode(p, write);
  const before = await head(p);
  const target = (await git(p, ['rev-parse', '--verify', `${sha ?? `origin/${p.branch}`}^{commit}`])).out.trim();
  const info = (await git(p, ['log', '-1', '--format=%h%n%s', target])).out.split('\n');
  Object.assign(record, { commit: target, message: info[1] ?? '' }); save();
  if (trigger === 'push' && target === before && target === lastGood) { write('This commit is already live. Nothing to do.\n'); return; }
  await checkout(p, target, write);

  const switched = []; // services that get another Node.js or Python, and what they had
  try {
    for (const s of p.services) {
      const dir = serviceDir(p, s), python = isPython(s, dir), had = s.run;
      s.run = { node: python && !JS.test(s.build) ? null : chosen('node', s), python: python ? chosen('python', s) : null };
      const other = (k) => (had?.[k]?.dir ?? '') !== (s.run[k]?.dir ?? '');
      if (other('node') || other('python')) {
        switched.push({ s, had });
        // The old libraries stay within reach until the new version has proved itself.
        if (other('python') && existsSync(join(dir, '.venv'))) { await shell(p, null, `cd ./${s.dir || '.'}; rm -rf .venv-before; mv .venv .venv-before`); s.installHash = null; }
      }
      save();
      const names = [s.run.python && `Python ${s.run.python.version}`, s.run.node && `Node.js ${s.run.node.version}`].filter(Boolean);
      if (names.length) write(`\n${s.name} uses ${names.join(' and ')}.\n`);
      await writeServiceFiles(p, s);
      const install = installCommand(s, dir);
      if (python) await preparePython(job);
      if (install) {
        const hash = await dependencyHash(p, s, install);
        const present = python ? s.install || existsSync(join(dir, '.venv')) : !existsSync(join(dir, 'package.json')) || existsSync(join(dir, 'node_modules')) || existsSync(join(repoDir(p), 'node_modules'));
        if (force || !present || hash !== s.installHash) {
          step(`${s.name}: ${install}`);
          s.installHash = null;
          if (force && python) await shell(p, s, 'rm -rf .venv ~/tools');
          await shell(p, s, install, { onData: write, timeout: 30 * 60_000, install: true });
          s.installHash = hash; save();
        } else write(`\n${s.name}: libraries unchanged, skipping install.\n`);
      }
      if (s.build) { step(`${s.name}: ${s.build}`); await shell(p, s, s.build, { onData: write, timeout: 30 * 60_000 }); }
      if (s.type === 'static' && !existsSync(join(dir, s.publishDir, 'index.html'))) {
        fail(`${s.name}: there is no index.html in "${join(s.dir, s.publishDir).replace(/\\/g, '/') || '/'}". Check the folder settings of this service.`);
      }
    }
    for (const s of p.services) if (s.release) { step(`${s.name}: ${s.release}`); await shell(p, s, s.release, { onData: write, timeout: 30 * 60_000 }); }
    for (const { s } of switched) await shell(p, s, 'rm -rf .venv-before');
  } catch (e) {
    const why = explain(job.log.slice(-20_000));
    if (why) e.message = `${why}\n${e.message}`;
    if (before && before !== target) {
      write('\nPutting the previous code back. Apps that were running were not restarted.\n');
      await checkout(p, before).catch(() => {});
    }
    for (const { s, had } of switched) {
      s.run = had; s.installHash = null; save();
      await shell(p, null, `cd ./${s.dir || '.'}; if [ -d .venv-before ]; then rm -rf .venv; mv .venv-before .venv; fi`).catch(() => {});
      if (s.deployed) await writeServiceFiles(p, s).catch(() => {});
    }
    throw e;
  }
  p.currentCommit = target;
  const problems = [];
  for (const s of p.services) {
    try {
      if (s.type === 'app') { step(`Starting ${s.name}`); await startAndCheck(p, s, write); }
      s.deployed = true; save();
      if (s.domains.length) await applySite(siteOf(p, s));
    } catch (e) { write(`\n${e.message}\n`); problems.push(e.message); }
  }
  if (problems.length) fail(`The new code is installed, but: ${problems.join(' ')}`);
  write('\nDeploy finished.\n');
}

/** Looks for new commits, so updates arrive even when GitHub cannot reach this server. */
export const checks = new Map();
export async function checkForPushes() {
  for (const p of [...state.projects]) {
    if (!p.autoDeploy || !p.services.length || !p.deployments.length || busy.has(p.id)) continue;
    const r = await git(p, ['ls-remote', 'origin', `refs/heads/${p.branch}`], { allowFail: true, timeout: 30_000 });
    const sha = /^[a-f0-9]{40}/.exec(r.out)?.[0];
    checks.set(p.id, { at: Date.now(), error: sha ? '' : 'GitHub could not be read. Check the GitHub access below.' });
    if (!sha || busy.has(p.id) || !p.autoDeploy || sha === p.seenCommit || sha === p.currentCommit) continue;
    const last = p.deployments[0];
    const first = !p.seenCommit; // a project from an older panel version
    p.seenCommit = sha; save();
    if (first && last && (last.trigger === 'rollback' || last.commit === sha)) continue;
    deploy(p, { trigger: 'push' });
  }
}

/** Forgets finished deploys and their logs. The newest and the last good one stay: the panel still needs them. */
export async function clearDeploys(p) {
  const keep = new Set([p.deployments[0], p.deployments.find((d) => d.status === 'success')]);
  const gone = p.deployments.filter((d) => !keep.has(d) && d.status !== 'running');
  let freed = 0;
  for (const d of gone) { freed += (await stat(logFile(d.id)).catch(() => null))?.size ?? 0; await rm(logFile(d.id), { force: true }); }
  p.deployments = p.deployments.filter((d) => !gone.includes(d)); save();
  return { deleted: gone.length, freed };
}

export const deployLog = (id) => readFile(logFile(id), 'utf8').catch(() => 'The log is no longer available.');

/** Points domains at a service and, when asked, turns on HTTPS. */
export function applyDomains(p, s, domains, https) {
  return startJob(`Domains for ${s.name}`, async (job) => {
    const previous = { domains: s.domains, ssl: s.ssl };
    const covered = s.ssl && https && domains.length && domains.every((d) => s.ssl.domains.includes(d));
    s.domains = domains; s.ssl = covered ? s.ssl : null;
    job.step('Updating Nginx');
    try { await applySite(siteOf(p, s)); } catch (e) { Object.assign(s, previous); throw e; }
    save();
    if (domains.length && https && !covered) {
      job.step(`Requesting a certificate for ${domains.join(', ')}`);
      s.ssl = await issueCert(`deckhand-${keyOf(p, s)}`, domains, job);
      await applySite(siteOf(p, s)).catch((e) => { s.ssl = null; throw e; });
      save();
    }
    job.write(domains.length ? `\nDone: ${https ? 'https' : 'http'}://${domains[0]}\n` : '\nDomains removed.\n');
  });
}

/** Saves environment changes to disk and restarts the app if it is already deployed. */
export async function applyEnv(p, s) {
  if (!s.deployed || busy.has(p.id)) return false;
  await writeServiceFiles(p, s);
  if (s.type !== 'app') return false;
  await run('systemctl', ['restart', unitOf(p, s)]);
  return true;
}

export async function usedPorts() {
  const r = await run('ss', ['-Hltn'], { allowFail: true });
  const ports = new Set(r.out.split('\n').map((l) => Number(l.trim().split(/\s+/)[3]?.split(':').pop())).filter(Boolean));
  for (const p of state.projects) for (const s of p.services) if (s.port) ports.add(s.port);
  return ports;
}

/** After a panel restart, deploys that were in progress can no longer finish. */
export function markInterrupted() {
  for (const p of state.projects) for (const d of p.deployments) if (d.status === 'running') { d.status = 'failed'; d.endedAt = Date.now(); d.message ||= 'Interrupted by a panel restart'; }
  save();
}
