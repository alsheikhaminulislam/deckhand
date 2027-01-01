// Long-running work (deploys, installs, certificates, console commands) with a live log.
import { randomHex, fail } from './util.js';

const jobs = new Map();
const MAX_LOG = 2_000_000;

export function startJob(title, work) {
  const job = {
    id: randomHex(8), title, status: 'running', log: '', startedAt: Date.now(), endedAt: null,
    listeners: new Set(), control: null,
    write(text) {
      if (job.log.length < MAX_LOG) job.log += text;
      for (const l of job.listeners) l('log', text);
    },
    step(text) { job.write(`\n\x1b[1m> ${text}\x1b[0m\n`); },
  };
  jobs.set(job.id, job);
  const finished = [...jobs.values()].filter((j) => j.endedAt);
  for (const old of finished.slice(0, Math.max(0, finished.length - 40))) jobs.delete(old.id);
  job.done = (async () => {
    try { await work(job); job.status = 'success'; }
    catch (e) { job.status = 'failed'; job.error = e.message; job.write(`\n${e.status ? e.message : e.stack}\n`); }
    job.endedAt = Date.now(); job.control = null;
    for (const l of job.listeners) l('end', job.status);
    job.listeners.clear();
  })();
  return job;
}

export const getJob = (id) => jobs.get(id) ?? fail('That task is no longer available.', 404);
export const anyRunning = () => [...jobs.values()].some((j) => !j.endedAt);
export const jobInfo = ({ id, title, status, startedAt, endedAt, error }) => ({ id, title, status, startedAt, endedAt, error });
