// The only place the panel starts other programs. Arguments are always passed as a list, never via a shell string.
import { spawn } from 'node:child_process';
import { writeFile, rename, chmod, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { UserError } from './util.js';

const BASE_ENV = {
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  LANG: 'C.UTF-8', HOME: '/root', SHELL: '/bin/bash',
};

/**
 * Options: user (drop to that account), cwd, env, input (stdin text), stdinFd / stdoutFd (files),
 * timeout ms (0 = none), onData(text), onStart({write, pause, resume, kill}), allowFail, signal.
 * Resolves to { code, out, err }.
 */
function realRun(cmd, args = [], o = {}) {
  const { user, cwd, env = {}, input, stdinFd, stdoutFd, timeout = 60_000, onData, onStart, allowFail, signal, maxBuffer = 16 << 20 } = o;
  const [file, argv] = user ? ['runuser', ['-u', user, '--', cmd, ...args]] : [cmd, args];
  return new Promise((ok, no) => {
    const child = spawn(file, argv, {
      cwd, detached: true, env: { ...BASE_ENV, ...env },
      stdio: [stdinFd ?? (input !== undefined || onStart ? 'pipe' : 'ignore'), stdoutFd ?? 'pipe', 'pipe'],
    });
    let out = '', err = '', problem = null;
    const kill = (why) => { problem ??= why; try { process.kill(-child.pid, 'SIGTERM'); } catch {} setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 4000).unref(); };
    const timer = timeout ? setTimeout(() => kill(`${cmd} took too long and was stopped.`), timeout) : null;
    const abort = () => kill('Stopped.');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout?.setEncoding('utf8').on('data', (d) => {
      if (onData) onData(d);
      if (out.length < maxBuffer) out += d; else if (!onData) kill('The result is too large to show.');
    });
    child.stderr.setEncoding('utf8').on('data', (d) => { if (onData) onData(d); if (err.length < maxBuffer) err += d; });
    child.stdin?.on('error', () => {});
    if (input !== undefined) child.stdin.end(input);
    onStart?.({ write: (t) => child.stdin?.write(t), pause: () => child.stdout?.pause(), resume: () => child.stdout?.resume(), kill: () => kill('Stopped.') });
    const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    child.on('error', (e) => { finish(); allowFail ? ok({ code: 127, out, err: e.message }) : no(new UserError(`Could not run ${cmd}: ${e.message}`, 500)); });
    child.on('close', (code) => {
      finish();
      if (problem && !allowFail) return no(new UserError(problem, 500));
      if (code !== 0 && !allowFail) return no(new UserError((err.trim() || out.trim().slice(-2000) || `${cmd} failed (exit code ${code}).`).slice(-4000), 500));
      ok({ code: code ?? 1, out, err });
    });
  });
}

export const run = process.env.DECKHAND_FAKE
  ? (await import(pathToFileURL(resolve(process.env.DECKHAND_FAKE)).href)).run
  : realRun;

/** Writes a file that only root controls, atomically and with the given mode. */
export async function writeRootFile(path, content, mode = 0o644) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.deckhand-tmp`;
  await writeFile(tmp, content, { mode: 0o600 });
  await chmod(tmp, mode);
  await rename(tmp, path);
}

/** Installs Ubuntu packages without prompts, waiting if another apt is running. */
export async function aptInstall(packages, onData) {
  const env = { DEBIAN_FRONTEND: 'noninteractive', NEEDRESTART_SUSPEND: '1' };
  const opts = { env, onData, timeout: 20 * 60_000 };
  await run('apt-get', ['-o', 'DPkg::Lock::Timeout=300', 'update'], opts);
  await run('apt-get', ['-o', 'DPkg::Lock::Timeout=300', 'install', '-y', ...packages], opts);
}
