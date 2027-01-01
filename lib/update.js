// Updating the panel itself. The work runs in its own systemd unit, because it restarts the panel halfway.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfg } from './config.js';
import { run } from './sys.js';
import { anyRunning } from './jobs.js';
import { fail } from './util.js';

const home = fileURLToPath(new URL('..', import.meta.url));
const UNIT = 'deckhand-update';
const git = (args, opts = {}) => run('git', args, { cwd: home, env: { GIT_TERMINAL_PROMPT: '0' }, ...opts });
const isActive = async () => /^(active|activating)/.test((await run('systemctl', ['is-active', UNIT], { allowFail: true })).out);

/** What the repository's own tests say about a commit: passed, failed, running or unknown. */
async function testResult(sha) {
  const repo = (await git(['remote', 'get-url', 'origin'], { allowFail: true })).out.trim().match(/github\.com[:/]([\w-]+\/[\w.-]+?)(?:\.git)?$/)?.[1];
  if (!repo) return 'unknown';
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/commits/${sha}/check-runs`, { headers: { 'user-agent': 'deckhand' }, signal: AbortSignal.timeout(10_000) });
    const runs = (await res.json()).check_runs;
    if (!res.ok || !runs?.length) return 'unknown';
    if (runs.some((r) => r.status !== 'completed')) return 'running';
    return runs.every((r) => ['success', 'skipped', 'neutral'].includes(r.conclusion)) ? 'passed' : 'failed';
  } catch { return 'unknown'; }
}

export async function checkUpdate() {
  const at = await git(['rev-parse', '--verify', 'HEAD'], { allowFail: true });
  if (at.code !== 0) fail('The panel was not installed with git clone, so it cannot update itself.');
  await git(['fetch', '--quiet']);
  const latest = (await git(['rev-parse', '--verify', '@{u}'])).out.trim();
  const changes = (await git(['log', '--format=%h%x09%s', '-n', '30', 'HEAD..@{u}'])).out.split('\n').filter(Boolean)
    .map((l) => ({ commit: l.split('\t')[0], message: l.split('\t').slice(1).join(' ') }));
  return { version: cfg.version, commit: at.out.trim().slice(0, 7), changes, tests: changes.length ? await testResult(latest) : 'unknown' };
}

export const lastUpdate = async () => (await readFile(join(cfg.dataDir, 'update-result'), 'utf8').catch(() => '')).trim();

export async function startUpdate() {
  if (await isActive()) fail('An update is already running.');
  if (anyRunning()) fail('Wait until the running deploy or task has finished, then update.');
  await run('systemd-run', [`--unit=${UNIT}`, '--collect', '--setenv=HOME=/root', '/usr/local/bin/deckhand', 'update']);
}

export async function updateProgress() {
  const log = await run('journalctl', ['-u', UNIT, '-n', '200', '--no-pager', '-o', 'cat', '--since', '-20min'], { allowFail: true });
  return { active: await isActive(), result: await lastUpdate(), log: log.out };
}
