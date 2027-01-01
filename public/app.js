import { h, api, toast, btn, field, check, form, dialog, confirmTyped, confirmClick, copyable, stream, jobDialog, closers, clean, bytes, ago } from './ui.js';

const root = document.getElementById('app');
const enc = encodeURIComponent;
const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };

// ---------- frame ----------

const NAV = [['#/', 'Projects', ['', 'new', 'p']], ['#/db', 'Databases', ['db']], ['#/server', 'Server', ['server']], ['#/settings', 'Settings', ['settings']]];
let main;
function frame(section) {
  if (!main?.isConnected) {
    main = h('main', {});
    root.replaceChildren(h('div', { class: 'shell' },
      h('nav', { class: 'side', 'aria-label': 'Main' }, h('a', { class: 'brand', href: '#/' }, h('img', { src: '/icon.svg', alt: '' }), h('span', {}, 'Deckhand')),
        NAV.map(([href, label]) => h('a', { class: 'item', href }, label)), h('div', { class: 'gap' }),
        btnPlain('Sign out', async () => { await api('POST', '/logout'); showLogin(); })), main));
  }
  root.querySelectorAll('nav.side a.item').forEach((a, i) => (NAV[i][2].includes(section) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
}
const btnPlain = (label, onclick) => h('button', { type: 'button', onclick }, label);

const head = (title, sub, actions, crumbs) => h('header', { class: 'top' }, h('div', {},
  crumbs && h('div', { class: 'crumb' }, crumbs.flatMap(([t, href], i) => [i ? ' / ' : '', h('a', { href }, t)])),
  h('h1', {}, title), sub && h('div', { class: 'sub' }, sub)), h('div', { class: 'row' }, actions));
const tabs = (base, list, current) => h('div', { class: 'tabs' }, list.map(([id, label]) => h('a', { href: `${base}/${id}`, 'aria-current': id === current && 'page' }, label)));
const section = (title, ...kids) => h('section', {}, title && h('h2', {}, title), kids);

const STATES = { running: 'ok', live: 'ok', success: 'ok', crashing: 'bad', failed: 'bad', stopped: 'mute', 'not deployed': 'mute', busy: 'warn busy' };
const badge = (s, text = s) => h('span', { class: `state ${STATES[s] ?? 'warn'}` }, text);

let turn = 0;
async function render() {
  const mine = ++turn;
  [...closers].forEach((c) => c());
  const [page = '', ...args] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  try {
    const view = await ({ '': projects, new: newProject, p: project, db: args.length ? database : databases, server: serverPage, settings }[page] ?? projects)(...args);
    if (mine !== turn) return;
    frame(page); main.replaceChildren(...[view].flat(Infinity).filter(Boolean));
  } catch (e) {
    if (mine !== turn || e.status === 401) return;
    frame(page); main.replaceChildren(h('h1', {}, 'This page could not be loaded'), h('p', { class: 'err' }, e.message), btn('Try again', render));
  }
}
addEventListener('hashchange', () => { scrollTo(0, 0); render(); });
addEventListener('signed-out', () => showLogin());

function showLogin() {
  turn++; [...closers].forEach((c) => c()); document.querySelectorAll('dialog').forEach((d) => d.remove());
  const f = form([h('h1', {}, 'Sign in to Deckhand'), field('Password', 'password', { type: 'password', autocomplete: 'current-password', required: true, hint: 'Forgot it? Run "deckhand reset-password" on the server.' })],
    'Sign in', async (d) => { await api('POST', '/login', d); await render(); });
  root.replaceChildren(h('div', { class: 'login' }, h('div', { class: 'art' }, h('img', { src: '/icon.svg', alt: '' })), f));
  f.elements.password.focus();
}

// ---------- projects ----------

async function projects() {
  const list = await api('GET', '/projects');
  if (!list.length) {
    return [head('Projects'), h('div', { class: 'empty' }, h('h2', {}, 'Put your first project online'),
      h('p', {}, 'Choose a GitHub repository. Deckhand downloads it, works out how to run it, keeps it running after crashes and reboots, and updates it each time you push.'),
      h('a', { class: 'btn main', href: '#/new' }, 'Add a project'))];
  }
  return [head('Projects', null, h('a', { class: 'btn main', href: '#/new' }, 'Add a project')),
    h('div', { class: 'list' }, list.map((p) => {
      const bad = p.services.find((s) => ['crashing', 'failed'].includes(s.status.state));
      const state = p.busy ? ['busy', 'deploying'] : bad ? [bad.status.state] : p.services.length && p.services.every((s) => ['running', 'live'].includes(s.status.state)) ? ['running'] : p.services.some((s) => s.deployed) ? ['stopped', 'partly stopped'] : ['not deployed'];
      const domain = p.services.flatMap((s) => s.domains)[0];
      return h('a', { class: 'item', href: `#/p/${p.id}` }, h('div', {}, h('strong', {}, p.name), h('div', { class: 'small mute' }, `${p.repo.github ?? p.repo.url}, ${p.branch}`)),
        h('div', { class: 'small' }, domain ?? h('span', { class: 'mute' }, 'No domain yet'), p.deployments[0] && h('div', { class: 'mute' }, `Last deploy ${ago(p.deployments[0].startedAt)}`)), badge(...state));
    }))];
}

async function newProject() {
  const s = await api('GET', '/settings');
  let repos = [], note = null;
  if (s.githubLogin) { try { repos = await api('GET', '/github/repos'); } catch (e) { note = e.message; } }
  const f = form([
    field('Repository', 'repo', { required: true, list: 'repos', placeholder: 'owner/name', hint: repos.length ? `Start typing to search the ${repos.length} repositories of ${s.githubLogin}.` : 'For example yourname/yourproject, or paste its GitHub address.' }),
    h('datalist', { id: 'repos' }, repos.map((r) => h('option', { value: r.name }))),
    h('div', { class: 'two' }, field('Project name', 'name', { required: true, maxlength: 40 }), field('Branch to deploy', 'branch', { value: 'main' })),
    check('This repository is private', 'private', true),
  ], 'Add project', async (d) => { const p = await api('POST', '/projects', d); if (p.warning) toast(p.warning); go(`#/p/${p.id}`); });
  f.elements.repo.addEventListener('input', () => {
    const r = repos.find((x) => x.name === f.elements.repo.value);
    if (!f.elements.name.dataset.typed) f.elements.name.value = f.elements.repo.value.replace(/\.git$/, '').split('/').pop().slice(0, 40);
    if (r) { f.elements.branch.value = r.branch; f.elements.private.checked = r.private; }
  });
  f.elements.name.addEventListener('input', () => { f.elements.name.dataset.typed = '1'; });
  return [head('Add a project', null, null, [['Projects', '#/']]), note && h('p', { class: 'err' }, note),
    !s.githubLogin && h('div', { class: 'note' }, h('p', {}, h('a', { href: '#/settings' }, 'Connect GitHub in Settings'), ' to pick from your repositories and have the key and webhook added for you. Without it you paste two things into GitHub yourself.')), f];
}

const deployNow = async (p, body = {}) => { await api('POST', `/projects/${p.id}/deploy`, body); go(`#/p/${p.id}/deploys`); };

async function project(id, tab = 'services', sid, stab) {
  if (tab === 's') return service(id, sid, stab);
  const p = await api('GET', `/projects/${enc(id)}`);
  const base = `#/p/${p.id}`;
  const body = await ({ services: projectServices, deploys: projectDeploys, github: projectGithub, options: projectOptions }[tab] ?? projectServices)(p);
  return [head(p.name, `${p.repo.github ?? p.repo.url}, ${p.branch}${p.currentCommit ? `, at ${p.currentCommit.slice(0, 7)}` : ''}`,
    p.services.length > 0 && btn(p.busy ? 'Deploying' : 'Deploy now', () => (p.busy ? go(`${base}/deploys`) : deployNow(p)), 'main'), [['Projects', '#/']]),
  tabs(base, [['services', 'Services'], ['deploys', 'Deploys'], ['github', 'GitHub'], ['options', 'Options']], tab), body];
}

function projectServices(p) {
  const list = h('div', { class: 'list' }, p.services.map((s) => h('a', { class: 'item', href: `#/p/${p.id}/s/${s.id}` },
    h('div', {}, h('strong', {}, s.name), h('div', { class: 'small mute' }, `${s.type === 'app' ? `App on port ${s.port}` : 'Website files'}, folder /${s.dir}`)),
    h('div', { class: 'small' }, s.domains.length ? s.domains.join(', ') : h('span', { class: 'mute' }, 'No domain yet'),
      s.status.memory > 0 && h('div', { class: 'mute' }, `${bytes(s.status.memory)} memory`)), badge(s.status.state))));
  const out = h('div', {});
  const scan = btn('Look for services', async () => {
    out.replaceChildren(h('p', { class: 'mute' }, 'Downloading the repository and looking through its folders.'));
    try {
      const { found } = await api('POST', `/projects/${p.id}/scan`);
      const fresh = found.filter((f) => !p.services.some((s) => s.dir === f.dir));
      out.replaceChildren(fresh.length ? h('div', { class: 'list' }, fresh.map((f) => h('div', { class: 'item' }, h('div', {}, h('strong', {}, f.dir || 'Main folder'), h('div', { class: 'small mute' }, f.label)),
        h('code', { class: 'small' }, f.start || f.build || 'Served as it is'), btn('Set up', () => serviceDialog(p, f), 'sm')))) : h('p', {}, 'Nothing new was recognised. Add a service by hand instead.'));
    } catch (e) { out.replaceChildren(h('p', { class: 'err' }, e.message), h('a', { href: `#/p/${p.id}/github` }, 'Open the GitHub tab')); }
  }, p.services.length ? '' : 'main');
  return [p.services.length ? section(null, list)
    : h('div', { class: 'note' }, h('p', {}, 'A service is one part of your project that runs or is served: an API, or a website. One repository can have several.'),
      p.repo.private && !p.githubKeyId && h('p', {}, 'This repository is private, so first ', h('a', { href: `#/p/${p.id}/github` }, 'add its deploy key to GitHub'), '.')),
  section(p.services.length ? 'Add another service' : 'Add services', h('div', { class: 'row' }, scan, btn('Add by hand', () => serviceDialog(p, {}))), h('br', {}), out)];
}

function serviceFields(s, editing) {
  const app = s.type !== 'static';
  return [
    !editing && h('div', { class: 'two' }, field('Name', 'name', { value: s.name ?? '', required: true, maxlength: 20 }), field('Kind', 'type', { value: s.type ?? 'app', options: [['app', 'App or API (keeps running)'], ['static', 'Website (HTML files)']] })),
    field('Folder in the repository', 'dir', { value: s.dir ?? '', mono: true, placeholder: 'backend', hint: 'Leave empty for the main folder.' }),
    h('div', { 'data-for': 'app', hidden: !app }, field('Start command', 'start', { value: s.start ?? '', mono: true, placeholder: 'npm start' })),
    h('div', { 'data-for': 'static', hidden: app, class: 'fields' }, field('Folder to publish', 'publishDir', { value: s.publishDir ?? '', mono: true, placeholder: 'dist', hint: 'Where index.html ends up, inside the folder above. Leave empty if it is right there.' }),
      check('Single-page app (React, Vue): send every address to index.html', 'spa', s.spa ?? true)),
    field('Build command', 'build', { value: s.build ?? '', mono: true, placeholder: 'npm run build', hint: 'Leave empty if nothing needs building.' }),
    h('details', { open: !!(s.release || s.install || s.nginxExtra) }, h('summary', {}, 'More settings'), h('div', {},
      field('Run before each start', 'release', { value: s.release ?? '', mono: true, placeholder: 'npm run migrate', hint: 'For example, updating database tables.' }),
      field('Install command', 'install', { value: s.install ?? '', mono: true, placeholder: 'Chosen automatically', hint: 'Only runs when the list of libraries changes.' }),
      h('div', { 'data-for': 'app', hidden: !app }, field('Port', 'port', { value: s.port ?? '', type: 'number', min: 1024, max: 65535, placeholder: 'Chosen automatically', hint: 'Your app receives it as PORT.' })),
      field('Extra Nginx lines', 'nginxExtra', { value: s.nginxExtra ?? '', type: 'area', mono: true, hint: 'Added inside this site\'s server block. Checked before use.' }))),
  ];
}
function serviceDialog(p, s) {
  const f = form(serviceFields(s, false), 'Add service', async (d) => { const r = await api('POST', `/projects/${p.id}/services`, d); dlg.close(); go(`#/p/${p.id}/s/${r.id}/env`); });
  f.elements.type.addEventListener('change', () => f.querySelectorAll('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== f.elements.type.value; }));
  const dlg = dialog('Add a service', f, h('p', {}), btn('Cancel', () => dlg.close()));
  dlg.style.maxWidth = '640px';
}

function projectDeploys(p) {
  const running = p.deployments.find((d) => d.status === 'running');
  const word = { push: 'Push to GitHub', manual: 'Started by you', rollback: 'Went back to this version' };
  const good = new Set();
  return [running && section('In progress', stream(`/jobs/${running.jobId}/stream`, () => setTimeout(render, 500))),
    p.deployments.length ? h('div', { class: 'list' }, p.deployments.map((d) => {
      const canGoBack = d.status === 'success' && d.commit !== p.currentCommit && !good.has(d.commit) && !p.busy;
      if (d.status === 'success') good.add(d.commit);
      return h('div', { class: 'item' }, h('div', {}, h('strong', {}, d.message || 'Deploy'), h('div', { class: 'small mute' }, `${d.commit.slice(0, 7)} ${ago(d.startedAt)}`)),
        h('div', { class: 'small mute' }, word[d.trigger], d.endedAt && `, took ${Math.round((d.endedAt - d.startedAt) / 1000)} s`),
        h('div', { class: 'row' }, badge(d.status === 'running' ? 'busy' : d.status, d.status === 'running' ? 'running' : undefined),
          d.endedAt && btn('Log', async () => { const { log } = await api('GET', `/projects/${p.id}/deployments/${d.id}/log`); const g = dialog(d.message || 'Deploy log', h('pre', { class: 'log' }, clean(log)), h('p', {}), btn('Close', () => g.close())); g.style.maxWidth = '860px'; }, 'sm'),
          canGoBack && btn('Go back to this', () => confirmClick('Go back to this version?', 'The code returns to this commit and is built and started again. Changes already made to your database are not undone. The next push deploys the newest code as usual.', 'Go back', () => deployNow(p, { sha: d.commit })), 'sm')));
    })) : h('p', { class: 'mute' }, p.services.length ? 'Nothing deployed yet. Press "Deploy now".' : 'Add a service first, then deploy.'),
    p.services.length > 0 && !p.busy && h('p', {}, h('br', {}), btn('Reinstall all libraries and deploy', () => deployNow(p, { force: true }), 'sm'))];
}

async function projectGithub(p) {
  const hook = await api('GET', `/projects/${p.id}/hook`);
  const { githubLogin } = await api('GET', '/settings');
  const url = p.repo.github && `https://github.com/${p.repo.github}/settings`;
  const auto = p.repo.github && githubLogin;
  return [
    section('Update on push', form([check(`Deploy automatically when someone pushes to ${p.branch}`, 'autoDeploy', p.autoDeploy), field('Branch', 'branch', { value: p.branch })], 'Save', async (d) => { await api('PATCH', `/projects/${p.id}`, d); toast('Saved'); render(); })),
    auto && section('Connection', h('p', { class: p.githubHookId && !p.hookStale ? 'ok' : 'warn' }, !p.githubHookId ? 'The webhook has not been created yet.' : p.hookStale ? 'A better address is available for the webhook. Reconnect to use it.' : 'GitHub tells Deckhand about each push.'),
      btn(p.githubHookId ? 'Reconnect' : 'Connect now', async () => { await api('POST', `/projects/${p.id}/hook`); toast('Connected to GitHub'); render(); }, p.githubHookId && !p.hookStale ? '' : 'main')),
    p.repo.private && section('Deploy key', h('p', {}, 'Lets this server read the private repository. It cannot change anything.', p.githubKeyId && ' Already added for you.'),
      !p.githubKeyId && h('p', {}, 'On GitHub, open ', url ? h('a', { href: `${url}/keys/new`, target: '_blank', rel: 'noopener' }, 'Settings, Deploy keys, Add deploy key') : 'the repository\'s deploy keys', ', paste this and leave "Allow write access" off.'), copyable(p.publicKey)),
    !p.githubHookId && section('Webhook by hand', h('p', {}, 'On GitHub, open ', url ? h('a', { href: `${url}/hooks/new`, target: '_blank', rel: 'noopener' }, 'Settings, Webhooks, Add webhook') : 'the webhook settings', ' and fill in:'),
      h('p', {}, h('strong', {}, 'Payload URL')), copyable(hook.url), h('p', {}, h('br', {}), h('strong', {}, 'Content type: '), 'application/json'), h('p', {}, h('strong', {}, 'Secret')), copyable(hook.secret),
      hook.insecure && h('div', {}, h('br', {}), h('p', { class: 'warn' }, 'This address uses the server\'s own certificate, so choose "Disable" under SSL verification. Pushes are still checked with the secret. Once a domain with HTTPS is set up, this page shows a better address.'))),
  ];
}

const projectOptions = (p) => section('Delete project', h('p', {}, 'Stops its services and removes its files, domains, certificates, webhook and deploy key from this server and GitHub. Files your app saved on this server are deleted too. Databases and the repository itself are kept.'),
  btn('Delete project', () => confirmTyped(`Delete ${p.name}?`, 'This cannot be undone.', p.name, 'Delete project', async (confirm) => { await api('DELETE', `/projects/${p.id}`, { confirm }); go('#/'); }), 'danger'));

// ---------- one service ----------

async function service(id, sid, tab) {
  const p = await api('GET', `/projects/${enc(id)}`);
  const s = p.services.find((x) => x.id === sid);
  if (!s) throw new Error('That service does not exist.');
  const app = s.type === 'app', base = `#/p/${p.id}/s/${s.id}`, path = `/projects/${p.id}/services/${s.id}`;
  tab ||= app ? 'logs' : 'domain';
  const views = { logs: serviceLogs, env: serviceEnv, domain: serviceDomain, console: serviceConsole, setup: serviceSetup };
  const power = async (action) => { await api('POST', `${path}/power`, { action }); toast({ start: 'Started', stop: 'Stopped', restart: 'Restarted' }[action]); render(); };
  const on = s.status.active || s.status.state === 'crashing';
  return [head(s.name, h('span', { class: 'row' }, badge(s.status.state), app && s.status.restarts > 0 && h('span', {}, `restarted itself ${s.status.restarts} times`), s.domains[0] && h('a', { href: `${s.ssl ? 'https' : 'http'}://${s.domains[0]}`, target: '_blank', rel: 'noopener' }, s.domains[0])),
    [app && s.deployed && on && btn('Restart', () => power('restart')), app && s.deployed && btn(on ? 'Stop' : 'Start', () => power(on ? 'stop' : 'start')), btn('Deploy now', () => deployNow(p), s.deployed ? '' : 'main')],
    [['Projects', '#/'], [p.name, `#/p/${p.id}`]]),
  tabs(base, [app && ['logs', 'Logs'], ['env', 'Environment'], ['domain', 'Domain'], ['console', 'Commands'], ['setup', 'Setup']].filter(Boolean), tab),
  await (views[tab] ?? serviceSetup)(p, s, path)];
}

const serviceLogs = (p, s, path) => (s.deployed ? stream(`${path}/logs`) : h('p', { class: 'mute' }, 'Logs appear here after the first deploy.'));

async function serviceEnv(p, s, path) {
  const [{ env }, { databases: dbs }] = await Promise.all([api('GET', `${path}/env`), api('GET', '/databases').catch(() => ({ databases: [] }))]);
  const own = dbs.filter((d) => d.managed);
  const f = form([field('Environment variables', 'env', { type: 'area', mono: true, rows: 16, value: env, placeholder: 'NODE_ENV=production\nAPI_KEY=...', hint: 'One NAME=value per line, as in a .env file. You can paste a whole file. Kept on this server only and saved as .env in the service\'s folder.' })],
    'Save', async (d) => { const r = await api('PUT', `${path}/env`, d); toast(r.restarted ? `Saved ${r.count} variables and restarted ${s.name}` : s.deployed && s.type === 'static' ? 'Saved. Deploy again to build with the new values.' : `Saved ${r.count} variables`); });
  const add = (text) => { const t = f.elements.env; t.value = `${t.value.trimEnd()}${t.value.trim() ? '\n' : ''}${text}\n`; t.scrollTop = t.scrollHeight; t.focus(); };
  const pick = h('select', { 'aria-label': 'Database' }, own.map((d, i) => h('option', { value: i }, `${d.name} (${d.engine})`))); pick.style.width = 'auto';
  return [h('div', { class: 'row' }, own.length ? [pick, btn('Insert database login', async () => { const d = own[pick.value]; add((await api('GET', `/databases/${d.engine}/${enc(d.name)}`)).credentials.env); }, 'sm')] : h('a', { href: '#/db' }, 'Create a database'),
    btn('Insert a random key', () => { const b = crypto.getRandomValues(new Uint8Array(32)); add(`SECRET_KEY=${btoa(String.fromCharCode(...b))}`); }, 'sm')), h('br', {}), f,
  s.type === 'app' && h('p', { class: 'small mute' }, h('br', {}), `PORT=${s.port} is always set for you.`)];
}

async function serviceDomain(p, s, path) {
  const { host } = await api('GET', '/settings');
  return [h('div', { class: 'note' }, h('p', {}, 'First, at the company where you bought the domain, add an ', h('strong', {}, 'A record'), ` for each name pointing to this server's IP address${/^[\d.]+$/.test(host) ? `, ${host}` : ''}.`),
    h('p', {}, 'On Cloudflare, set the record to "DNS only" until the certificate has been issued.')),
  form([field('Domains', 'domains', { value: s.domains.join('\n'), type: 'area', rows: 3, mono: true, placeholder: 'example.com\nwww.example.com', hint: 'One per line. Leave empty to take this service off the internet.' }),
    check('Use HTTPS with a free Let\'s Encrypt certificate that renews itself (this accepts their terms of service)', 'https', s.ssl || !s.domains.length)],
  'Apply', async (d) => { await jobDialog(await api('PUT', `${path}/domains`, d)); render(); }),
  s.domains.length > 0 && h('p', { class: s.ssl ? 'ok' : 'warn' }, h('br', {}), s.ssl ? 'HTTPS is on.' : 'This service is on plain HTTP.')];
}

function serviceConsole(p, s, path) {
  const out = h('div', {});
  const f = form(field('Command', 'command', { mono: true, required: true, placeholder: s.type === 'app' ? 'npm run create-owner' : 'ls', hint: `Runs in /${s.dir} with this service's environment, as the project's own limited account.` }), 'Run', async (d) => {
    const job = await api('POST', `${path}/console`, d);
    const answer = h('input', { class: 'mono', name: 'text', 'aria-label': 'Answer', placeholder: 'Type an answer and press Enter', autocomplete: 'off' });
    const line = h('form', { class: 'row' }, answer, h('button', { class: 'btn' }, 'Send'), btn('Stop', () => api('POST', `/jobs/${job.id}/stop`), 'danger'));
    answer.style.flex = '1';
    line.addEventListener('submit', (ev) => { ev.preventDefault(); const text = answer.value; answer.value = ''; api('POST', `/jobs/${job.id}/input`, { text }).catch((e) => toast(e.message)); });
    out.replaceChildren(stream(`/jobs/${job.id}/stream`, () => line.remove()), h('br', {}), line);
    answer.focus();
  });
  return [f, h('br', {}), out];
}

const serviceSetup = (p, s, path) => [section(null, form(serviceFields(s, true), 'Save', async (d) => { await api('PATCH', path, d); toast('Saved. Deploy to use the new settings.'); render(); })),
  section('Remove service', h('p', {}, 'Stops it and removes its domains and certificate. The project and its code stay.'),
    btn('Remove service', () => confirmTyped(`Remove ${s.name}?`, 'Its environment variables are deleted too.', s.name, 'Remove service', async () => { await api('DELETE', path); go(`#/p/${p.id}`); }), 'danger'))];

// ---------- databases ----------

async function databases() {
  const { engines, databases: list, backupErrors } = await api('GET', '/databases');
  const ready = engines.filter((e) => e.running);
  return [head('Databases', null, ready.length > 0 && btn('Create a database', () => {
    const d = dialog('Create a database', form([field('Type', 'engine', { options: ready.map((e) => [e.engine, e.label]) }), field('Name', 'name', { required: true, pattern: '[a-z][a-z0-9_]*', maxlength: 31, mono: true, placeholder: 'myproject', hint: 'Lowercase letters, numbers and underscores. A login with a strong password is made for you.' })], 'Create',
      async (x) => { const r = await api('POST', `/databases/${x.engine}`, { name: x.name }); d.close(); go(`#/db/${x.engine}/${enc(r.name)}`); }), h('p', {}), btn('Cancel', () => d.close()));
  }, 'main')),
  backupErrors.map((e) => h('p', { class: 'err' }, `The last automatic backup failed. ${e}`)),
  engines.map((e) => section(e.label,
    e.error && h('p', { class: 'err' }, e.error),
    !e.installed ? [h('p', { class: 'mute' }, 'Not installed on this server.'), btn(`Install ${e.label}`, async () => { await jobDialog(await api('POST', `/engines/${e.engine}/install`)); render(); })]
      : !e.running ? h('p', { class: 'warn' }, 'Installed, but not running. Start it from the Server page.')
        : list.some((d) => d.engine === e.engine) ? h('div', { class: 'list' }, list.filter((d) => d.engine === e.engine).map((d) => h('a', { class: 'item', href: `#/db/${d.engine}/${enc(d.name)}` }, h('div', {}, h('strong', {}, d.name), !d.managed && h('div', { class: 'small mute' }, 'Created outside Deckhand')), h('span', { class: 'small mute' }, d.autoBackup ? 'Backed up daily' : 'No automatic backups'), h('span', { class: 'small' }, bytes(d.size)))))
          : !e.error && h('p', { class: 'mute' }, 'No databases yet.')))];
}

async function database(engine, name, tab = 'tables', schema, table, page) {
  const path = `/databases/${enc(engine)}/${enc(name)}`, base = `#/db/${enc(engine)}/${enc(name)}`;
  const d = await api('GET', path);
  const views = { tables: () => (table ? dbRows(d, path, base, schema, table, Number(page) || 0) : dbTables(d, path, base)), query: () => dbQuery(d, path), login: () => dbLogin(d), backups: () => dbBackups(d, path), options: () => dbOptions(d, path) };
  return [head(d.name, `${engine === 'postgres' ? 'PostgreSQL' : 'MySQL'}, ${bytes(d.size)}`, null, [['Databases', '#/db']]),
    tabs(base, [['tables', 'Tables'], ['query', 'Run SQL'], ['login', 'Login details'], ['backups', 'Backups'], ['options', 'Options']], tab), await (views[tab] ?? views.tables)()];
}

const grid = (columns, rows) => h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, columns.map((c) => h('th', {}, c)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', { class: 'cell', title: c }, c)))))));

const dbTables = (d, path, base) => [h('div', { class: 'row' }, btn('Create a table', () => tableDialog(d, path), 'main')), h('br', {}),
  d.tables.length ? h('div', { class: 'list' }, d.tables.map((t) => h('a', { class: 'item', href: `${base}/tables/${enc(t.schema || '-')}/${enc(t.name)}` }, h('strong', {}, t.schema && t.schema !== 'public' ? `${t.schema}.${t.name}` : t.name), h('span', { class: 'small mute' }, `About ${t.rows} rows`), h('span', { class: 'small' }, bytes(t.size))))) : h('p', { class: 'mute' }, 'No tables yet. Many apps create their own tables the first time they are deployed.')];

async function tableDialog(d, path) {
  const types = (await api('GET', '/databases')).types[d.engine];
  const cols = h('div', { class: 'cols' });
  const addCol = (name = '', type = types[2], primary = false) => {
    const row = h('div', {}, h('input', { class: 'mono', value: name, placeholder: 'column_name', 'aria-label': 'Column name' }), h('select', { 'aria-label': 'Type' }, types.map((t) => h('option', { selected: t === type }, t))),
      ['Key', 'Required', 'Unique'].map((l, i) => h('label', {}, h('input', { type: 'checkbox', checked: i === 0 && primary }), l)), btn('Remove', () => row.remove(), 'sm'));
    cols.append(row);
  };
  addCol('id', types[0], true); addCol('name', d.engine === 'postgres' ? 'text' : 'varchar(255)');
  const dlg = dialog('Create a table', form([field('Table name', 'name', { required: true, mono: true, placeholder: 'customers' }), cols, h('div', {}, btn('Add column', () => addCol(), 'sm'))], 'Create table', async ({ name }) => {
    const columns = [...cols.children].map((r) => { const [n, k, q, u] = r.querySelectorAll('input'); return { name: n.value, type: r.querySelector('select').value, primary: k.checked, required: q.checked, unique: u.checked }; });
    await api('POST', `${path}/tables`, { name, columns }); dlg.close(); toast(`Created ${name}`); render();
  }), h('p', {}), btn('Cancel', () => dlg.close()));
  dlg.style.maxWidth = '820px';
}

async function dbRows(d, path, base, schemaArg, table, page) {
  const schema = schemaArg === '-' ? '' : schemaArg;
  const t = await api('POST', `${path}/rows`, { schema, table, page });
  const here = `${base}/tables/${enc(schemaArg)}/${enc(table)}`;
  return [section(table, t.rows.length ? grid(t.columns.map((c) => c.name), t.rows) : h('p', { class: 'mute' }, 'This table is empty.'), h('br', {}),
    h('div', { class: 'row' }, page > 0 && h('a', { class: 'btn sm', href: `${here}/${page - 1}` }, 'Previous 50'), t.more && h('a', { class: 'btn sm', href: `${here}/${page + 1}` }, 'Next 50'), h('a', { class: 'btn sm', href: `${base}/tables` }, 'All tables'))),
  section('Columns', grid(['Name', 'Type', 'Can be empty', 'Default'], t.columns.map((c) => [c.name, c.type, c.nullable ? 'yes' : 'no', c.default]))),
  section('Delete table', btn('Delete table', () => confirmTyped(`Delete ${table}?`, 'All of its rows are deleted. Make a backup first if you may need them.', table, 'Delete table', async (confirm) => { await api('POST', `${path}/drop-table`, { schema, table, confirm }); go(`${base}/tables`); }), 'danger'))];
}

function dbQuery(d, path) {
  const out = h('div', {});
  const f = form(field('SQL', 'sql', { type: 'area', mono: true, rows: 8, required: true, placeholder: 'SELECT * FROM customers LIMIT 20;', hint: 'Runs directly on this database, including changes and deletes.' }), 'Run', async (x) => {
    out.replaceChildren();
    const r = await api('POST', `${path}/query`, x);
    out.replaceChildren(r.notes && h('p', { class: 'mute' }, r.notes), r.columns.length ? grid(r.columns, r.rows) : h('p', { class: 'ok' }, 'Done.'), r.columns.length ? h('p', { class: 'small mute' }, r.total > r.rows.length ? `Showing the first ${r.rows.length} of ${r.total} rows` : `${r.total} rows`) : '');
  });
  f.style.maxWidth = 'none';
  return [f, h('br', {}), out];
}

const dbLogin = (d) => (d.credentials ? [h('p', {}, 'Only programs on this server can connect. To use these in a project, open the service\'s Environment tab and choose "Insert database login".'),
  [['Connection address', 'url'], ['User', 'user'], ['Password', 'password'], ['Host', 'host'], ['Port', 'port'], ['Database', 'database']].map(([l, k]) => h('div', {}, h('p', {}, h('strong', {}, l)), copyable(String(d.credentials[k])), h('br', {})))]
  : h('p', {}, 'This database was created outside Deckhand, so its password is not known here. Your app\'s existing .env file has it.'));

const dbBackups = (d, path) => [section(null, form(check('Back up every night, and keep the last 14', 'autoBackup', d.autoBackup), 'Save', async (x) => { await api('PATCH', path, x); toast('Saved'); render(); }),
  h('p', { class: 'small mute' }, h('br', {}), 'Backups are stored on this same server. Download one now and then, in case the whole server is lost.')),
section('Backups', h('div', { class: 'row' }, btn('Back up now', async () => { await jobDialog(await api('POST', `${path}/backup`)); render(); }, 'main')), h('br', {}),
  d.backups.length ? h('div', { class: 'list' }, d.backups.map((b) => h('div', { class: 'item' }, h('code', {}, b.file), h('span', { class: 'small mute' }, `${new Date(b.time).toLocaleString()}, ${bytes(b.size)}`),
    h('div', { class: 'row' }, h('a', { class: 'btn sm', href: `/api${path}/backups/${enc(b.file)}`, download: b.file }, 'Download'),
      btn('Restore', () => confirmTyped('Restore this backup?', `The current data in ${d.name} is replaced by this backup. A copy of the current data is saved first.`, d.name, 'Restore', async () => { const job = await api('POST', `${path}/restore`, { file: b.file }); jobDialog(job).then(render); }), 'sm'))))) : h('p', { class: 'mute' }, 'No backups yet.'))];

const dbOptions = (d, path) => section('Delete database', h('p', {}, 'Deletes the database and its login. A last backup is saved on the server first.'),
  btn('Delete database', () => confirmTyped(`Delete ${d.name}?`, 'Apps that use it will stop working.', d.name, 'Delete database', async (confirm) => { await api('DELETE', path, { confirm }); go('#/db'); }), 'danger'));

// ---------- server and settings ----------

async function serverPage() {
  const s = await api('GET', '/server');
  const fact = (label, value, used) => { const i = h('i', { class: used > 0.9 && 'hot' }); if (used != null) i.style.width = `${Math.min(100, used * 100)}%`; return h('div', {}, h('dt', {}, label), h('dd', {}, value), used != null && h('div', { class: 'bar' }, i)); };
  const open = s.ports.filter((p) => p.public && ![22, 80, 443].includes(p.port) && p.program !== 'sshd');
  return [head(s.hostname, `Up ${Math.floor(s.uptime / 86400)} days`),
    section(null, h('dl', { class: 'facts' }, fact('Processor', `${Math.round((s.load / s.cores) * 100)}%`, s.load / s.cores), fact('Memory', `${bytes(s.memory.used)} of ${bytes(s.memory.total)}`, s.memory.used / s.memory.total), fact('Disk', `${bytes(s.disk.used)} of ${bytes(s.disk.total)}`, s.disk.used / s.disk.total)),
      !s.memory.swap && s.memory.total < 2.2e9 && h('p', { class: 'warn' }, h('br', {}), 'This server has little memory and no swap, so large builds may be stopped halfway.')),
    section('Firewall', s.firewall === 'on' ? h('p', { class: 'ok' }, 'On.') : s.firewall === 'missing' ? h('p', { class: 'warn' }, 'The ufw firewall is not installed.')
      : [h('p', { class: 'warn' }, 'Off. Anything your apps open can be reached from the internet directly.'), btn('Turn on', () => confirmClick('Turn on the firewall?', `SSH, web traffic and this panel stay open. Everything else is closed${open.length ? `, including ports now open to the internet: ${open.map((p) => p.port).join(', ')} (the panel's own port stays open)` : ''}.`, 'Turn on', async () => { await api('POST', '/server/firewall'); toast('The firewall is on'); render(); }))]),
    section('System services', h('div', { class: 'list' }, s.services.map((x) => h('div', { class: 'item' }, h('strong', {}, x.name), badge(x.active ? 'running' : 'stopped'), btn(x.active ? 'Restart' : 'Start', async () => { await api('POST', '/server/restart', { unit: x.unit }); toast(`${x.name} restarted`); render(); }, 'sm'))))),
    s.pm2.length > 0 && section('Apps run by PM2', h('p', { class: 'mute' }, 'These were set up outside Deckhand. They keep working as before.'), h('div', { class: 'list' }, s.pm2.map((a) => h('div', { class: 'item' }, h('div', {}, h('strong', {}, a.name), h('div', { class: 'small mute' }, a.cwd)), h('div', { class: 'small' }, badge(a.status === 'online' ? 'running' : 'stopped', a.status), h('div', { class: 'mute' }, `${bytes(a.memory)}, ${a.restarts} restarts`)),
      h('div', { class: 'row' }, (a.status === 'online' ? ['restart', 'stop'] : ['start']).map((act) => btn(act[0].toUpperCase() + act.slice(1), async () => { await api('POST', '/server/pm2', { id: a.id, action: act }); render(); }, 'sm'))))))),
    section('Ports in use', grid(['Port', 'Program', 'Reachable from'], s.ports.map((p) => [String(p.port), p.program, p.public ? (s.firewall === 'on' ? 'Anywhere the firewall allows' : 'Anywhere') : 'This server only']))),
    h('p', { class: 'small mute' }, `Deckhand ${s.version}, Node.js ${s.node}`)];
}

const TESTS = { passed: ['ok', 'The tests on GitHub passed.'], failed: ['bad', 'The tests on GitHub failed for this version. Better not install it.'], running: ['warn', 'The tests on GitHub are still running. Better wait for them.'], unknown: ['mute', ''] };

function updateSection(s) {
  const out = h('div', {});
  const look = btn('Check for updates', async () => {
    const u = await api('GET', '/update');
    if (!u.changes.length) { out.replaceChildren(h('p', { class: 'ok' }, 'You have the newest version.')); return; }
    const [cls, text] = TESTS[u.tests];
    out.replaceChildren(h('p', {}, h('strong', {}, `${u.changes.length === 30 ? 'At least 30' : u.changes.length} new change${u.changes.length > 1 ? 's' : ''}`)),
      h('ul', {}, u.changes.map((c) => h('li', {}, c.message, ' ', h('code', { class: 'mute' }, c.commit)))), text && h('p', { class: cls }, text),
      btn('Update the panel', () => confirmClick('Update the panel?', `The panel restarts and you sign in again. Your projects, sites and databases keep running. ${text}`, 'Update', async () => { await api('POST', '/update'); watchUpdate(); }), u.tests === 'passed' || u.tests === 'unknown' ? 'main' : ''));
  });
  return section('Panel updates',
    s.lastUpdate === 'undone' && h('p', { class: 'bad' }, 'The last update did not start, so the previous version was put back.'),
    s.lastUpdate === 'broken' && h('p', { class: 'bad' }, 'The last update failed, and the previous version could not be put back completely.'),
    s.lastUpdate === 'failed' && h('p', { class: 'bad' }, 'The last update could not be downloaded.'),
    h('p', {}, `This is version ${s.version}. After you push new panel code to GitHub, install it from here.`), look, h('br', {}), h('br', {}), out);
}

async function watchUpdate() {
  const log = h('pre', { class: 'log' }), status = h('p', { class: 'state busy warn' }, 'Updating. This usually takes under a minute.');
  const d = dialog('Updating the panel', status, log);
  d.style.maxWidth = '860px';
  const end = Date.now() + 10 * 60_000;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 1500));
    // Plain fetch: errors are expected here, while the panel restarts.
    const res = await fetch('/api/update/progress').catch(() => null);
    if (res?.status === 401) { location.reload(); return; } // the restarted panel answers and wants a new sign-in
    if (!res?.ok) continue;
    const p = await res.json();
    log.textContent = clean(p.log); log.scrollTop = log.scrollHeight;
    if (!p.active) {
      status.className = `state ${p.result === 'ok' ? 'ok' : 'bad'}`; status.textContent = p.result === 'ok' ? 'Finished' : 'The update did not finish';
      d.append(h('p', {}), btn('Close', () => d.close())); return;
    }
  }
  status.className = 'state bad'; status.textContent = 'The panel has not come back yet. Run "deckhand logs" on the server to see why.';
}

// GitHub fills in its form from these. It has no option for the repository choice.
const TOKEN_PAGE = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'Deckhand panel', description: 'Lets the Deckhand server panel list repositories, add read-only deploy keys and create webhooks.',
  expires_in: 'none', administration: 'write', repository_hooks: 'write' })}`;

async function settings() {
  const s = await api('GET', '/settings');
  const put = (msg) => async (d) => { await api('PUT', '/settings', d); toast(msg); render(); };
  return [head('Settings'),
    updateSection(s),
    section('GitHub', s.githubLogin ? [h('p', { class: 'ok' }, `Connected as ${s.githubLogin}.`), btn('Disconnect', () => put('Disconnected')({ githubToken: '' }))]
      : [h('p', {}, 'With a token, Deckhand lists your repositories and adds deploy keys and webhooks for you.'),
        h('ol', {}, h('li', {}, h('a', { href: TOKEN_PAGE, target: '_blank', rel: 'noopener' }, 'Open the token page on GitHub'), '. The name, description, permissions and expiry (never) are already filled in.'),
          h('li', {}, 'Under "Repository access", choose which repositories Deckhand may use. Choosing only the ones you need is safer.'),
          h('li', {}, 'Press "Generate token", copy it and paste it here. It never expires, so delete it on GitHub if you stop using Deckhand.')),
        form(field('GitHub token', 'githubToken', { type: 'password', required: true, autocomplete: 'off' }), 'Connect', put('Connected to GitHub'))]),
    section('Panel address', h('p', {}, s.panel?.ssl ? ['The panel is at ', h('a', { href: `https://${s.panel.domain}` }, `https://${s.panel.domain}`), '.'] : 'Give the panel its own domain to get rid of the browser\'s certificate warning. Point an A record at this server first. The certificate comes from Let\'s Encrypt; applying accepts their terms of service.'),
      form(field('Domain', 'domain', { value: s.panel?.domain ?? '', mono: true, placeholder: 'panel.example.com', hint: `The panel also stays available at the server's IP address on port ${s.port}.` }), 'Apply', async (d) => { await jobDialog(await api('PUT', '/settings/panel-domain', d)); render(); })),
    section('Certificate email', form(field('Email', 'email', { type: 'email', value: s.email, hint: 'Optional. Given to Let\'s Encrypt when certificates are requested.' }), 'Save', put('Saved'))),
    section('Password', form([field('Current password', 'current', { type: 'password', required: true, autocomplete: 'current-password' }), field('New password', 'next', { type: 'password', required: true, minlength: 12, autocomplete: 'new-password', hint: 'At least 12 characters. Other signed-in browsers are signed out.' })], 'Change password', async (d, f) => { await api('POST', '/password', d); f.reset(); toast('Password changed'); }))];
}

api('GET', '/session').then(render).catch((e) => (e.status === 401 ? null : showLogin()));
