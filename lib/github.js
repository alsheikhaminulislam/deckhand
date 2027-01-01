// Optional GitHub connection: lists repositories, adds the read-only deploy key and creates the webhook.
import { state } from './store.js';
import { fail } from './util.js';

async function api(path, { method = 'GET', body, token = state.settings.githubToken } = {}) {
  if (!token) fail('Connect GitHub in Settings first.');
  let res;
  try {
    res = await fetch(`https://api.github.com${path}`, {
      method, signal: AbortSignal.timeout(20_000), body: body && JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'deckhand', 'x-github-api-version': '2022-11-28' },
    });
  } catch { fail('GitHub could not be reached from this server.', 502); }
  const data = await res.json().catch(() => null);
  if (res.ok) return data;
  const detail = [data?.message, ...(data?.errors ?? []).map((e) => e.message)].filter(Boolean).join(' ');
  const err = (m) => { const e = new Error(m); e.github = res.status; e.status = 400; throw e; };
  if (res.status === 401) err('GitHub rejected the token. Create a new one and save it in Settings.');
  if (res.status === 403 || res.status === 404) err(`GitHub refused this: the token needs "Administration" and "Webhooks" read and write access to the repository. (${detail})`);
  return err(`GitHub said: ${detail || res.status}`);
}

export const whoami = async (token) => (await api('/user', { token })).login;

export async function listRepos() {
  const all = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await api(`/user/repos?per_page=100&sort=pushed&page=${page}`);
    all.push(...batch.map((r) => ({ name: r.full_name, private: r.private, branch: r.default_branch })));
    if (batch.length < 100) break;
  }
  return all;
}

export async function addDeployKey(p) {
  const key = await api(`/repos/${p.repo.github}/keys`, { method: 'POST', body: { title: `deckhand-${p.id}`, key: p.publicKey, read_only: true } });
  p.githubKeyId = key.id;
}

export async function connectHook(p, { url, insecure }) {
  const body = { active: true, events: ['push'], config: { url, content_type: 'json', secret: p.hookSecret, insecure_ssl: insecure ? '1' : '0' } };
  if (p.githubHookId) {
    try { await api(`/repos/${p.repo.github}/hooks/${p.githubHookId}`, { method: 'PATCH', body }); p.githubHookUrl = url; return; }
    catch (e) { if (e.github !== 404) throw e; }
  }
  try { p.githubHookId = (await api(`/repos/${p.repo.github}/hooks`, { method: 'POST', body: { name: 'web', ...body } })).id; }
  catch (e) {
    // Somebody added the same address by hand: take that one over, so its secret is right.
    const same = /already exists/i.test(e.message) && (await api(`/repos/${p.repo.github}/hooks?per_page=100`)).find((x) => x.config?.url === url);
    if (!same) throw e;
    await api(`/repos/${p.repo.github}/hooks/${same.id}`, { method: 'PATCH', body });
    p.githubHookId = same.id;
  }
  p.githubHookUrl = url;
}

/** Removes what the panel added to the repository. Best effort: the token may have been revoked. */
export async function disconnect(p) {
  if (!state.settings.githubToken || !p.repo.github) return;
  if (p.githubHookId) await api(`/repos/${p.repo.github}/hooks/${p.githubHookId}`, { method: 'DELETE' }).catch(() => {});
  if (p.githubKeyId) await api(`/repos/${p.repo.github}/keys/${p.githubKeyId}`, { method: 'DELETE' }).catch(() => {});
}
