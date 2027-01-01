// Extra versions of Node.js and Python, next to the ones Ubuntu has. They live in their own folders, so nothing that
// is already on the server changes, and the panel keeps running on the version it was installed with.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { cfg } from './config.js';
import { run } from './sys.js';
import { state, save } from './store.js';
import { startJob } from './jobs.js';
import { preparePython, pythonReady } from './python.js';
import { fail, randomHex } from './util.js';

const LABEL = { node: 'Node.js', python: 'Python' };
const LINE = { node: /^[1-9]\d$/, python: /^3\.\d{1,2}$/ };
const folder = (...p) => join(cfg.runtimesDir, ...p);
const slashes = (p) => p.replace(/\\/g, '/');
export const kindOk = (k) => (Object.hasOwn(LABEL, k) ? k : fail('Unknown language.', 404));
const of = (kind) => state.runtimes[kind];

/** '' means the version of the server itself. */
export function checkLine(kind, line) {
  line = String(line ?? '');
  if (line && !Object.hasOwn(of(kind).installed, line)) fail(`${LABEL[kind]} ${line.slice(0, 10)} is not installed. Add it under Settings first.`);
  return line;
}

/** The version a service gets on its next deploy, or null for the server's own. */
export function chosen(kind, s) {
  const line = s[kind] || of(kind).default, r = of(kind).installed[line];
  return r ? { line, version: r.version, dir: r.dir } : null;
}

/** Shell lines that put the chosen versions first. `s.run` is what the last deploy used. */
export function useRuntimes(s) {
  const dirs = [s?.run?.python?.dir, s?.run?.node?.dir].filter(Boolean);
  if (!dirs.length) return '';
  return `export PATH="${dirs.map((d) => `${d}/bin`).join(':')}:$PATH"\n${s.run.python ? `export UV_PYTHON="${s.run.python.dir}/bin/python3"\n` : ''}`;
}

const services = () => state.projects.flatMap((p) => p.services.map((s) => ({ p, s })));
const usersOf = (kind, line) => services().filter(({ s }) => s[kind] === line || s.run?.[kind]?.line === line).map(({ p, s }) => `${p.name} / ${s.name}`);

export async function listRuntimes() {
  const version = async (cmd, arg, re) => re.exec((await run(cmd, [arg], { allowFail: true })).out)?.[1] ?? '';
  const [node, python, ready] = await Promise.all([version('node', '-v', /v([\d.]+)/), version('python3', '--version', /Python ([\d.]+)/), pythonReady()]);
  const view = (kind, server) => ({ server, default: of(kind).default, installed: Object.entries(of(kind).installed).map(([line, r]) => ({ line, version: r.version, uses: usersOf(kind, line) }))
    .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true })) });
  return { node: view('node', node || process.version.slice(1)), python: { ...view('python', python), ready } };
}

const curl = (args, o = {}) => run('curl', ['-fsSL', '--proto', '=https', '--retry', '2', ...args], { timeout: 60_000, ...o });
let releases = null;
/** Every long-term version from nodejs.org, and the newest one. */
export async function nodeReleases() {
  if (releases && Date.now() - releases.at < 3600_000) return releases.list;
  let all;
  try { all = JSON.parse((await curl(['https://nodejs.org/dist/index.json'])).out); } catch { fail('nodejs.org did not answer. Check the server\'s internet connection and try again.'); }
  const file = `linux-${process.arch}`, seen = new Map();
  for (const r of all) {
    const m = /^v((\d+)\.\d+\.\d+)$/.exec(r.version);
    if (!m || Number(m[2]) < 18 || seen.has(m[2]) || !r.files?.includes(file)) continue;
    if (seen.size && !r.lts) continue;
    seen.set(m[2], { line: m[2], version: m[1], lts: !!r.lts, old: Date.now() - Date.parse(r.date) > 240 * 86400_000 });
  }
  releases = { at: Date.now(), list: [...seen.values()] };
  return releases.list;
}

async function installNode(line, job) {
  const r = (await nodeReleases()).find((x) => x.line === line) ?? fail(`There is no Node.js ${line} for this server.`);
  if (of('node').installed[line]?.version === r.version) return job.write(`Node.js ${r.version} is already the newest ${line}.\n`);
  const name = `node-v${r.version}-linux-${process.arch}.tar.gz`, from = `https://nodejs.org/dist/v${r.version}`, dir = folder('node', r.version), part = `${dir}.part`, file = `${part}.tar.gz`;
  try {
    for (const x of [part, file]) await rm(x, { recursive: true, force: true });
    await mkdir(part, { recursive: true });
    job.step(`Downloading Node.js ${r.version} from nodejs.org`);
    const sums = (await curl([`${from}/SHASUMS256.txt`])).out;
    await curl(['-o', file, `${from}/${name}`], { timeout: 15 * 60_000 });
    const hash = createHash('sha256');
    for await (const c of createReadStream(file)) hash.update(c);
    if (!sums.split('\n').includes(`${hash.digest('hex')}  ${name}`)) fail('The download is damaged, so it was not installed. Try again.');
    job.step('Unpacking');
    await run('tar', ['-xzf', file, '-C', part, '--strip-components=1', '--no-same-owner'], { timeout: 5 * 60_000 });
    await run(join(part, 'bin/node'), ['-v'], { onData: job.write });
    await run('chmod', ['a+rx', folder('node')]);
    await run('chmod', ['-R', 'a+rX', part]); // the projects' own accounts have to read it
    await rm(dir, { recursive: true, force: true });
    await rename(part, dir);
  } finally { for (const x of [part, file]) await rm(x, { recursive: true, force: true }); }
  return { version: r.version, dir: slashes(dir) };
}

async function installPython(line, job) {
  await preparePython(job);
  const uv = folder('uv/bin/uv');
  job.step('Getting uv, which downloads Python');
  await run('python3', ['-m', 'venv', folder('uv')], { onData: job.write, timeout: 5 * 60_000 });
  await run(folder('uv/bin/pip'), ['install', '-q', '-U', '--disable-pip-version-check', 'uv'], { onData: job.write, timeout: 10 * 60_000 });
  // Each version gets a new folder: a Python cannot be moved later, and running apps keep the one they started with.
  const slot = folder('python', `${line}-${randomHex(4)}`);
  await mkdir(slot, { recursive: true });
  try {
    job.step(`Downloading Python ${line}`);
    await run(uv, ['python', 'install', line], { cwd: slot, onData: job.write, timeout: 15 * 60_000, env: { UV_PYTHON_INSTALL_DIR: slot, UV_PYTHON_INSTALL_BIN: '0', UV_NO_CONFIG: '1' } });
    const name = (await readdir(slot)).find((n) => /^cpython-\d+\.\d+\.\d+-linux/.test(n)) ?? fail(`There is no finished Python ${line} yet, only a test version.`);
    const version = name.split('-')[1];
    if (of('python').installed[line]?.version === version) {
      await rm(slot, { recursive: true, force: true });
      return job.write(`Python ${version} is already the newest ${line}.\n`);
    }
    await run('chmod', ['a+rx', folder('python')]);
    await run('chmod', ['-R', 'a+rX', slot]); // the projects' own accounts have to read it
    await run(join(slot, name, 'bin/python3'), ['--version'], { onData: job.write });
    return { version, dir: slashes(join(slot, name)) };
  } catch (e) { await rm(slot, { recursive: true, force: true }); throw e; }
}

let working = false;
/** Adds a version, or brings an installed one up to date. */
export function addRuntime(kind, line) {
  line = String(line ?? '').trim();
  if (!LINE[kind].test(line)) fail(kind === 'node' ? 'Choose a Node.js version, for example 22.' : 'Enter a Python version such as 3.12.');
  if (working) fail('Another version is being installed. Wait until it is finished.');
  working = true;
  return startJob(`${LABEL[kind]} ${line}`, async (job) => {
    try {
      const made = await (kind === 'node' ? installNode : installPython)(line, job), before = of(kind).installed[line];
      if (!made) return;
      of(kind).installed[line] = made; save();
      await sweep(kind);
      job.write(`\n${LABEL[kind]} ${made.version} is ready.${before ? ' Services that use it switch on their next deploy.' : ''}\n`);
    } finally { working = false; }
  });
}

export async function removeRuntime(kind, line) {
  if (!checkLine(kind, line)) fail('The server\'s own version cannot be removed.');
  if (working) fail('A version is being installed. Wait until it is finished.');
  if (of(kind).default === line) fail('This is the default. Choose another default first.');
  const users = usersOf(kind, line);
  if (users.length) fail(`Still used by ${users.join(', ')}. Choose another version there and deploy first.`);
  delete of(kind).installed[line]; save();
  await sweep(kind);
}

/** Deletes folders that no installed version and no running service needs any more. */
async function sweep(kind) {
  const needed = [...Object.values(of(kind).installed).map((r) => r.dir), ...services().map(({ s }) => s.run?.[kind]?.dir)].filter(Boolean);
  for (const name of await readdir(folder(kind)).catch(() => [])) {
    const dir = slashes(folder(kind, name));
    if (!needed.some((n) => n === dir || n.startsWith(`${dir}/`))) await rm(dir, { recursive: true, force: true });
  }
}
