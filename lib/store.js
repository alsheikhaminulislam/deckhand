// Panel state: one JSON file, readable by root only, replaced atomically on each save.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { cfg } from './config.js';
import { fail } from './util.js';

const file = join(cfg.dataDir, 'state.json');
mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });

export const state = {
  settings: { email: '', githubToken: '', githubLogin: '', host: '', panel: null },
  projects: [],
  databases: {},
  runtimes: { node: { default: '', installed: {} }, python: { default: '', installed: {} } },
  ...(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}),
};

export function save() {
  writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export const getProject = (id) => state.projects.find((p) => p.id === id) ?? fail('That project does not exist.', 404);
export const getService = (p, sid) => p.services.find((s) => s.id === sid) ?? fail('That service does not exist.', 404);
