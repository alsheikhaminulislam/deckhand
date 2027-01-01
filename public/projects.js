// Projects and their services.
import { h, api, enc, go, render, head, tabs, section, panel, badge, icon, toast, btn, field, check, form, dialog, confirmTyped, confirmClick, copyable, copyText, stream, jobDialog, clean, bytes, ago, ticks, svg } from './ui.js';
import { openTerminal } from './terminal.js';

const DAY = 86400_000;
/** What the deploys of the last weeks looked like: one column a day, one dot a deploy. */
function activity(list) {
  const days = innerWidth < 780 ? 14 : 30, today = new Date().setHours(0, 0, 0, 0), first = new Date(today); first.setDate(first.getDate() - days + 1);
  const recent = list.flatMap((p) => p.deployments).filter((d) => d.startedAt >= first), done = recent.filter((d) => d.endedAt);
  if (!recent.length) return null;
  const used = list.filter((p) => p.deployments.some((d) => d.startedAt >= first)).length;
  const cols = Array.from({ length: days }, (_, i) => { const t = new Date(first); t.setDate(t.getDate() + i); return { t, good: 0, bad: 0 }; });
  for (const d of recent) { const c = cols[Math.round((new Date(d.startedAt).setHours(0, 0, 0, 0) - first) / DAY)]; if (c) c[d.status === 'failed' ? 'bad' : 'good']++; }
  const rows = 9, per = Math.max(1, Math.ceil(Math.max(...cols.map((c) => c.good + c.bad)) / rows)), step = 20, W = days * step, H = rows * 16 + 46, x = (i) => i * step + step / 2, y = (n) => H - 28 - n * 16;
  const name = (t) => t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), worked = done.filter((d) => d.status === 'success').length;
  const times = done.map((d) => d.endedAt - d.startedAt).sort((a, b) => a - b), middle = times[times.length >> 1] / 1000;
  const cut = list.some((p) => p.deployments.length >= 25 && p.deployments.at(-1).startedAt >= first);
  const line = (k, v) => h('div', { class: 'line' }, h('span', { class: 'mute' }, k), h('code', {}, v));
  const plot = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${recent.length} deploys in the last ${days} days, ${done.length - worked} failed` },
    cols.map((c, i) => { const bad = Math.ceil(c.bad / per), good = Math.min(rows - bad, Math.ceil(c.good / per));
      return svg('g', {}, svg('title', {}, `${name(c.t)}: ${c.good + c.bad} deploys${c.bad ? `, ${c.bad} failed` : ''}`), Array.from({ length: rows }, (_, n) => svg('circle', { cx: x(i), cy: y(n), r: n < good + bad ? 5.5 : 1.2, class: n < good ? 'ok' : n < good + bad ? 'bad' : 'none' })),
        (days - 1 - i) % 7 === 0 && i < days - 1 ? svg('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, name(c.t)) : ''); }),
    svg('rect', { x: W - 46, y: 0, width: 46, height: 17, rx: 3 }), svg('text', { x: W - 23, y: 12, 'text-anchor': 'middle', class: 'tag' }, 'TODAY'), svg('path', { d: `M${W - 1} 10V${H - 20}`, class: 'now' }));
  return section(null, h('div', { class: 'row', style: 'margin-bottom:16px' }, h('h2', { style: 'margin:0' }, `Deploys, last ${days} days`), h('div', { class: 'legend cap' }, h('span', {}, 'Worked'), h('span', { class: 'no' }, 'Failed'))),
    h('div', { class: 'activity' }, h('div', {}, h('p', { class: 'big' }, String(recent.length)), h('p', { class: 'small mute' }, cut ? 'Or more: only the newest 25 of each project are kept.' : `deploy${recent.length > 1 ? 's' : ''} in ${used} project${used > 1 ? 's' : ''}`),
      done.length > 0 && [line('Worked', `${Math.round((worked / done.length) * 100)}%`), line('Usual time', middle >= 90 ? `${(middle / 60).toFixed(1)} min` : `${Math.round(middle)} s`)], line('Last one', ago(Math.max(...recent.map((d) => d.startedAt))))),
    h('div', { class: 'plot' }, plot, per > 1 && h('p', { class: 'small mute' }, `One dot is up to ${per} deploys.`))));
}

/** Everything that waits for a person, most urgent first. */
function needsYou(list, updates) {
  const all = [];
  for (const p of list) {
    const last = p.deployments[0], crash = p.services.filter((s) => s.status.state === 'crashing' || s.status.state === 'failed');
    for (const s of crash) all.push([0, 'Crashed', `${s.name} in ${p.name} does not stay up`, 'See its last log lines', `#/p/${p.id}/s/${s.id}/logs`]);
    if (last?.status === 'failed') all.push([1, 'Failed', `The last deploy of ${p.name} failed`, last.error?.split('\n')[0].slice(0, 120) || 'See what went wrong', `#/p/${p.id}/deploys`, last.startedAt]);
    else if (!p.services.length) all.push([2, 'Set up', `Choose what to run in ${p.name}`, 'Tick the folders you want online', `#/p/${p.id}`]);
    else if (!p.deployments.length) all.push([2, 'Ready', `Deploy ${p.name} for the first time`, 'It is set up but not online yet', `#/p/${p.id}`]);
  }
  if (updates) all.push([3, 'Update', 'A new version of DeckPanel is ready', 'Your projects keep running while it installs', '#/settings']);
  return all.sort((a, b) => a[0] - b[0]);
}

export async function projects() {
  const [list, session] = await Promise.all([api('GET', '/projects'), api('GET', '/session').catch(() => null)]);
  const add = h('a', { class: 'btn main', href: '#/new' }, icon('plus'), 'Add a project');
  if (!list.length) {
    return [head('Projects'), h('div', { class: 'empty' }, h('h2', {}, 'Put your first project online'),
      h('p', {}, 'Choose a GitHub repository and tick the folders you want to run. DeckPanel keeps them running after crashes and reboots, and updates them each time you push.'), add)];
  }
  const needs = needsYou(list, session?.updates), up = list.flatMap((p) => p.services).filter((s) => ['running', 'live'].includes(s.status.state)).length;
  const rows = section('All projects', h('div', { class: 'list' }, list.map((p) => {
      const bad = p.services.find((x) => ['crashing', 'failed'].includes(x.status.state));
      const state = p.busy ? ['busy', 'deploying'] : bad ? [bad.status.state] : p.services.length && p.services.every((x) => ['running', 'live'].includes(x.status.state)) ? ['running'] : p.services.some((x) => x.deployed) ? ['stopped', 'partly stopped'] : ['not deployed'];
      const domain = p.services.flatMap((x) => x.domains)[0], last = p.deployments[0];
      return h('a', { class: 'item proj', href: `#/p/${p.id}` }, h('div', {}, h('strong', {}, p.name), h('div', { class: 'small mute' }, `${p.repo.github ?? p.repo.url}, ${p.branch}`)), ticks(p.deployments),
        h('div', { class: 'small' }, domain ?? h('span', { class: 'mute' }, 'No domain yet'), last && h('div', { class: last.status === 'failed' ? 'bad' : 'mute' }, `${last.status === 'failed' ? 'Last deploy failed' : 'Last deploy'} ${ago(last.startedAt)}`)), badge(...state));
    })));
  return [head('Projects', `${list.length} project${list.length > 1 ? 's' : ''}, ${up} service${up === 1 ? '' : 's'} running`, add), activity(list),
    needs.length ? h('div', { class: 'split' }, rows, section(null, h('h2', {}, 'Needs you', h('span', { class: 'count' }, String(needs.length))), h('div', { class: 'needs' }, needs.map(([, tag, title, why, href, at]) =>
      h('a', { class: 'need', href }, h('div', { class: 'row' }, h('span', { class: 'tag' }, tag), at && h('span', { class: 'small mute' }, ago(at))), h('strong', {}, title), h('div', { class: 'small mute' }, why)))))) : rows];
}

export async function newProject() {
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
  return [head('Add a project', null, null, [['Projects', '#/']]), note && h('div', { class: 'note bad' }, note),
    !s.githubLogin && h('div', { class: 'note' }, h('p', {}, h('a', { href: '#/settings' }, 'Connect GitHub in Settings'), ' to pick from your repositories and have the access key and webhook added for you. Without it you paste the key into GitHub yourself.')), panel(f)];
}

const deployNow = async (p, body = {}) => { await api('POST', `/projects/${p.id}/deploy`, body); go(`#/p/${p.id}/deploys`); };

export async function project(id, tab = 'services', sid, stab) {
  if (tab === 's') return service(id, sid, stab);
  if (tab === 'github') tab = 'options';
  const p = await api('GET', `/projects/${enc(id)}`), base = `#/p/${p.id}`;
  const views = { services: projectServices, deploys: projectDeploys, options: projectOptions };
  if (!views[tab]) tab = 'services';
  return [head(p.name, `${p.repo.github ?? p.repo.url}, ${p.branch}${p.currentCommit ? `, at ${p.currentCommit.slice(0, 7)}` : ''}${p.autoDeploy ? ', updates itself' : ''}`,
    p.services.length > 0 && btn(p.busy ? 'Deploying' : 'Deploy now', () => (p.busy ? go(`${base}/deploys`) : deployNow(p)), 'main'), [['Projects', '#/']]),
  tabs(base, [['services', 'Services'], ['deploys', 'Deploys'], ['options', 'Options']], tab), await views[tab](p)];
}

const keySteps = (p) => [h('p', {}, 'This repository is private. On GitHub, open ', p.repo.github ? h('a', { href: `https://github.com/${p.repo.github}/settings/keys/new`, target: '_blank', rel: 'noopener' }, 'Add deploy key') : 'the repository\'s deploy keys', ', paste this key and leave "Allow write access" off. It lets this server read this repository only.'), copyable(p.publicKey)];

/** What is left to do once the services run. Done things disappear; the whole box can be put away. */
function nextSteps(p) {
  const key = `steps-${p.id}`, site = p.services.find((s) => s.type === 'static') ?? p.services.find((s) => !s.worker) ?? p.services[0], sites = p.services.filter((s) => !s.worker);
  if (!p.services.some((s) => s.deployed) || localStorage.getItem(key)) return null;
  const at = (s, t) => `#/p/${p.id}/s/${s.id}/${t}`, bare = sites.filter((s) => !s.domains.length), plain = p.services.find((s) => s.domains.length && !s.ssl);
  const steps = [
    bare.length > 0 && bare.length === sites.length && [`Give ${site.name} a domain`, 'So people can open it. One service can have several domains.', at(site, 'domain')],
    bare.length > 0 && bare.length < sites.length && [`Give ${bare[0].name} a domain too`, 'Only if browsers or other apps must reach it, for example at api.example.com.', at(bare[0], 'domain')],
    plain && [`Turn on HTTPS for ${plain.name}`, 'Free, and it renews itself.', at(plain, 'domain')],
    !p.githubHookId && !p.hookPing && p.autoDeploy && ['Get updates within seconds', 'Connect GitHub, so a push starts a deploy right away.', `#/p/${p.id}/options`],
    ['Back up your database', 'Choose the database, then Backups, and switch on the schedule.', '#/db'],
  ].filter(Boolean);
  return section('What to do next', h('div', { class: 'list' }, steps.map(([t, why, href]) => h('a', { class: 'item', href }, h('strong', {}, t), h('span', { class: 'small mute' }, why), h('span', { class: 'small' }, 'Open')))),
    h('p', {}, h('br', {}), btn('Hide this', () => { localStorage.setItem(key, '1'); render(); }, 'sm')));
}

function projectServices(p) {
  const list = p.services.length > 0 && section(null, h('div', { class: 'list' }, p.services.map((s) => h('a', { class: 'item', href: `#/p/${p.id}/s/${s.id}` },
    h('div', {}, h('strong', {}, s.name), h('div', { class: 'small mute' }, `${s.worker ? 'Bot or worker' : s.type === 'app' ? `App on port ${s.port}` : 'Website files'}, folder /${s.dir}`)),
    h('div', { class: 'small' }, s.domains.length ? s.domains.join(', ') : !s.worker && h('span', { class: 'mute' }, 'No domain yet'),
      s.status.memory > 0 && h('div', { class: 'mute' }, `${bytes(s.status.memory)} memory`)), badge(s.status.state)))));
  const waiting = p.services.filter((s) => s.type === 'app' && !s.envCount && !s.deployed);
  const last = p.deployments[0];
  const hint = last?.status === 'failed' ? h('div', { class: 'note bad' }, h('p', {}, h('strong', {}, 'The last deploy failed. '), last.error?.split('\n')[0]), h('a', { href: `#/p/${p.id}/deploys` }, 'See what went wrong'))
    : waiting.length > 0 && h('div', { class: 'note' }, h('p', {}, 'Before the first deploy, add the settings and database login your app needs: ', waiting.map((s, i) => [i > 0 && ', ', h('a', { href: `#/p/${p.id}/s/${s.id}/env` }, `environment of ${s.name}`)]), '. Skip this if it needs none.'));

  const out = h('div', {});
  const look = async () => {
    out.replaceChildren(h('p', { class: 'state busy warn' }, 'Downloading the repository and looking through its folders'));
    try { const r = await api('POST', `/projects/${p.id}/scan`); out.replaceChildren(chooser(p, r)); }
    catch (e) { out.replaceChildren(h('div', { class: 'note bad' }, h('p', { class: 'err' }, e.message)), btn('Try again', look)); }
  };
  if (!p.services.length) {
    if (p.repo.private && !p.githubKeyId && !p.repoOk) return section('Give this server access', panel(...keySteps(p), h('br', {}), btn('I\'ve added it, continue', look, 'main')), h('br', {}), out);
    look();
    return section('What do you want to run?', out);
  }
  return [hint, list, last?.status !== 'failed' && nextSteps(p), section('Add another service', h('p', { class: 'mute' }, 'DeckPanel can look for folders it knows how to run, or you fill in the folder and commands yourself. The same folder can be used more than once.'),
    h('div', { class: 'row' }, btn('Look through its folders', look), btn([icon('plus'), 'Set it up myself'], () => serviceDialog(p, {}, []))), h('br', {}), out)];
}

/** Ticking a folder is enough: how to install, build and start it has been worked out already. */
function chooser(p, { found, folders }) {
  const fresh = found.filter((f) => !p.services.some((s) => s.dir === f.dir));
  const rows = fresh.map((f) => {
    const box = h('input', { type: 'checkbox', checked: fresh.length === 1 });
    return { f, box, el: h('label', { class: 'item pick' }, box, h('div', {}, h('strong', {}, f.dir ? `/${f.dir}` : 'The main folder'), h('div', { class: 'small mute' }, f.label)),
      h('code', { class: 'mute' }, [f.build, f.start].filter(Boolean).join(', then ') || 'Shown to visitors as it is'), btn('Change', () => serviceDialog(p, f, folders), 'sm')) };
  });
  const only = check('Download only the folders I use', 'only', p.onlyServiceFolders);
  return h('div', {}, rows.length ? h('div', { class: 'list' }, rows.map((r) => r.el)) : h('p', {}, 'Nothing new was recognised. Choose a folder and say how to run it.'), h('br', {}), folders.length > 0 && rows.length > 0 && [only, h('br', {})],
    h('div', { class: 'row' }, rows.length > 0 && btn('Add what I ticked', async () => {
      const picked = rows.filter((r) => r.box.checked).map((r) => r.f);
      if (!picked.length) throw new Error('Tick at least one folder.');
      const names = new Set(p.services.map((s) => s.id));
      for (const f of picked) {
        let name = f.name; for (let i = 2; names.has(name.toLowerCase()); i++) name = `${f.name.slice(0, 17)}-${i}`;
        names.add(name.toLowerCase());
        await api('POST', `/projects/${p.id}/services`, { ...f, name });
      }
      await api('PATCH', `/projects/${p.id}`, { onlyServiceFolders: only.querySelector('input').checked });
      toast('Added'); render();
    }, 'main'), btn('Choose another folder', () => serviceDialog(p, {}, folders))));
}

function versionField(p, s, kind, name) {
  const r = p.runtimes[kind];
  if (!r.lines.length) return null;
  return field(`${name} version`, kind, { value: s[kind] ?? '', options: [['', `Same as Settings (${r.default || 'the server\'s own'})`], ...r.lines.map((v) => [v, `${name} ${v}`])] });
}
function serviceFields(p, s, editing, folders = []) {
  const versions = [versionField(p, s, 'node', 'Node.js'), versionField(p, s, 'python', 'Python')].filter(Boolean);
  const app = s.type !== 'static';
  return [
    !editing && h('div', { class: 'two' }, field('Name', 'name', { value: s.name ?? '', required: true, maxlength: 20 }), field('What is it?', 'type', { value: s.type ?? 'app', options: [['app', 'A program that keeps running'], ['static', 'Website files']] })),
    field('Folder in the repository', 'dir', { value: s.dir ?? '', mono: true, list: 'folders', placeholder: 'backend', hint: 'Leave empty for the main folder.' }), h('datalist', { id: 'folders' }, folders.map((f) => h('option', { value: f }))),
    h('div', { 'data-for': 'app', hidden: !app, class: 'fields' }, field('Start command', 'start', { value: s.start ?? '', mono: true, placeholder: 'npm start', hint: 'Python example: gunicorn app:app --bind 127.0.0.1:$PORT' }),
      check('It is a bot or background worker, without a web address', 'worker', s.worker)),
    h('div', { 'data-for': 'static', hidden: app, class: 'fields' }, field('Folder to publish', 'publishDir', { value: s.publishDir ?? '', mono: true, placeholder: 'dist', hint: 'Where index.html ends up, inside the folder above. Leave empty if it is right there.' }),
      check('Single-page app (React, Vue): send every address to index.html', 'spa', s.spa ?? true)),
    field('Build command', 'build', { value: s.build ?? '', mono: true, placeholder: 'npm run build', hint: 'Leave empty if nothing needs building.' }),
    h('details', { open: !!(s.release || s.install || s.nginxExtra || s.node || s.python) }, h('summary', {}, 'More settings'), h('div', {},
      versions.length ? h('div', { class: 'two' }, versions) : h('p', { class: 'small mute' }, 'Other Node.js and Python versions can be added under ', h('a', { href: '#/settings' }, 'Settings'), '.'),
      field('Run before each start', 'release', { value: s.release ?? '', mono: true, placeholder: 'npm run migrate', hint: 'For example, updating database tables. With Django: python manage.py migrate' }),
      field('Install command', 'install', { value: s.install ?? '', mono: true, placeholder: 'Chosen automatically', hint: 'Only runs when the list of libraries changes.' }),
      h('div', { 'data-for': 'app', hidden: !app }, field('Port', 'port', { value: s.port ?? '', type: 'number', min: 1024, max: 65535, placeholder: 'Chosen automatically', hint: 'Your app receives it as PORT.' })),
      field('Extra Nginx lines', 'nginxExtra', { value: s.nginxExtra ?? '', type: 'area', mono: true, hint: 'Added inside this site\'s server block. Checked before use.' }))),
  ];
}
function serviceDialog(p, s, folders) {
  const f = form(serviceFields(p, s, false, folders), 'Add', async (d) => { const r = await api('POST', `/projects/${p.id}/services`, d); dlg.close(); go(`#/p/${p.id}/s/${r.id}/env`); });
  f.elements.type.addEventListener('change', () => f.querySelectorAll('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== f.elements.type.value; }));
  f.elements.dir.addEventListener('change', () => { if (!f.elements.name.value) f.elements.name.value = f.elements.dir.value.split('/').pop().slice(0, 20); });
  const dlg = dialog('Add a service', f, h('p', {}), btn('Cancel', () => dlg.close()));
  dlg.style.maxWidth = '640px';
}

const showLog = (title, log) => {
  const pre = h('pre', { class: 'log' }, log), g = dialog(title, pre, h('p', {}), h('div', { class: 'row' }, btn('Copy', () => copyText(log)), btn('Close', () => g.close())));
  g.style.maxWidth = '880px'; pre.scrollTop = pre.scrollHeight;
};
const logOf = async (p, d) => clean((await api('GET', `/projects/${p.id}/deployments/${d.id}/log`)).log);

/** The newest deploy, when it failed: the reason in words, then the end of its log. */
async function whatFailed(p) {
  const d = p.deployments[0];
  if (d?.status !== 'failed') return null;
  const log = await logOf(p, d).catch(() => ''), pre = h('pre', { class: 'log', tabindex: '0', 'aria-label': 'End of the log' }, log.trimEnd().split('\n').slice(-60).join('\n'));
  requestAnimationFrame(() => { pre.scrollTop = pre.scrollHeight; });
  pre.style.maxHeight = '320px';
  return section('The last deploy failed', h('div', { class: 'note bad' }, h('p', { class: 'err' }, d.error || d.message || 'The log below shows what happened.')), pre, h('br', {}),
    h('div', { class: 'row' }, btn('Whole log', () => showLog(d.message || 'Deploy log', log), 'sm'), btn('Copy the log', () => copyText(log), 'sm')));
}

async function projectDeploys(p) {
  const running = p.deployments.find((d) => d.status === 'running');
  const word = { push: 'New code on GitHub', manual: 'Started by you', rollback: 'Went back to this version' };
  const good = new Set();
  return [running && section('In progress', stream(`/jobs/${running.jobId}/stream`, () => setTimeout(render, 500))), await whatFailed(p),
    p.deployments.length ? h('div', { class: 'list' }, p.deployments.map((d) => {
      const canGoBack = d.status === 'success' && d.commit !== p.currentCommit && !good.has(d.commit) && !p.busy;
      if (d.status === 'success') good.add(d.commit);
      return h('div', { class: 'item' }, h('div', {}, h('strong', {}, d.message || 'Deploy'), h('div', { class: 'small mute' }, `${d.commit.slice(0, 7)} ${ago(d.startedAt)}`)),
        h('div', { class: 'small mute' }, word[d.trigger], d.endedAt && `, took ${Math.round((d.endedAt - d.startedAt) / 1000)} s`),
        h('div', { class: 'row' }, badge(d.status === 'running' ? 'busy' : d.status, d.status === 'running' ? 'running' : undefined),
          d.endedAt && btn('Log', async () => showLog(d.message || 'Deploy log', await logOf(p, d)), 'sm'),
          canGoBack && btn('Go back to this', () => confirmClick('Go back to this version?', 'The code returns to this commit and is built and started again. Changes already made to your database are not undone. The next push deploys the newest code as usual.', 'Go back', () => deployNow(p, { sha: d.commit })), 'sm')),
        d.status === 'failed' && d.error && h('div', { class: 'wide small bad' }, d.error.split('\n').slice(0, 2).join('\n').slice(0, 400)));
    })) : h('p', { class: 'mute' }, p.services.length ? 'Nothing deployed yet. Press "Deploy now".' : 'Choose what to run first, then deploy.'),
    h('div', { class: 'row', style: 'margin-top:16px' }, p.services.length > 0 && !p.busy && btn('Reinstall all libraries and deploy', () => deployNow(p, { force: true }), 'sm'),
      p.deployments.length > 2 && btn('Clear old deploys and logs', () => confirmClick('Clear old deploys?', 'Deletes this list and its logs to free disk space. The newest deploy and the last one that worked stay. You can no longer go back to the older versions from here.', 'Clear', async () => { const r = await api('POST', `/projects/${p.id}/deployments/clear`); toast(`${r.deleted} deleted, ${bytes(r.freed)} freed`); render(); }), 'sm'))];
}

async function projectOptions(p) {
  const [hook, { githubLogin }] = await Promise.all([api('GET', `/projects/${p.id}/hook`), api('GET', '/settings')]);
  const url = p.repo.github && `https://github.com/${p.repo.github}/settings`, auto = p.repo.github && githubLogin;
  const patch = (msg) => async (d) => { await api('PATCH', `/projects/${p.id}`, d); toast(msg); render(); };
  const reachable = p.repoOk || p.githubKeyId;
  const instant = p.lastPush || p.hookPing || (p.githubHookId && !p.hookStale);
  const connect = async () => { await api('POST', `/projects/${p.id}/hook`); toast('Connected to GitHub'); render(); };
  return [
    section('Automatic updates', panel(
      p.autoDeploy ? h('p', { class: 'state ok' }, `On: new code on ${p.branch} goes live by itself`) : h('p', { class: 'state mute' }, 'Off: new code waits until you press "Deploy now"'),
      p.autoDeploy && h('ul', { class: 'small' },
        h('li', {}, 'DeckPanel looks at GitHub every 30 seconds. ', p.lastCheck ? (p.lastCheck.error ? h('span', { class: 'bad' }, p.lastCheck.error) : `Last looked ${ago(p.lastCheck.at)}.`) : p.deployments.length ? 'The first look is coming up.' : 'This starts after the first deploy.'),
        h('li', {}, instant ? `The webhook is connected, so updates start within seconds.${p.lastPush ? ` Last push ${ago(p.lastPush.at)}: ${p.lastPush.message || p.lastPush.commit}` : ''}` : (p.hookError ? h('span', { class: 'bad' }, `The webhook could not be added by itself. ${p.hookError}`) : githubLogin ? 'With a webhook, GitHub tells this server about a push at once. Connect it below.' : ['With a webhook, GitHub tells this server about a push at once. ', h('a', { href: '#/settings' }, 'Connect GitHub in Settings'), ' and it is added for you.']))),
      form([check('Put new code live automatically', 'autoDeploy', p.autoDeploy), field('Branch', 'branch', { value: p.branch })], 'Save', patch('Saved')))),
    section('GitHub access',
      auto && (!p.githubHookId || p.hookStale) && panel(h('p', {}, p.hookStale ? 'A better address is available for the webhook. Reconnect to use it.' : 'Add the webhook and the access key on GitHub for you.'), btn(p.hookStale ? 'Reconnect' : 'Connect now', connect, 'main')),
      p.repo.private && h('details', { class: 'panel', open: !reachable }, h('summary', {}, 'Deploy key ', h('span', { class: reachable ? 'ok small' : 'warn small' }, reachable ? 'working' : 'not added yet')), h('div', {}, keySteps(p))),
      h('details', { class: 'panel' }, h('summary', {}, 'Webhook ', h('span', { class: instant ? 'ok small' : 'mute small' }, instant ? 'connected' : 'not connected')), h('div', {},
        p.githubHookId ? [h('p', {}, 'DeckPanel added this webhook to the repository for you.'), auto && h('div', {}, btn('Reconnect', connect, 'sm'))]
          : [h('p', {}, 'On GitHub, open ', url ? h('a', { href: `${url}/hooks/new`, target: '_blank', rel: 'noopener' }, 'Add webhook') : 'the webhook settings', ', choose content type application/json, and fill in:'),
            h('div', {}, h('p', {}, 'Payload URL'), copyable(hook.url)), h('div', {}, h('p', {}, 'Secret'), copyable(hook.secret)),
            hook.insecure && h('p', { class: 'warn' }, 'This address uses the server\'s own certificate, so choose "Disable" under SSL verification. Pushes are still checked with the secret. Once a domain has HTTPS, this page shows a better address.')]))),
    section('Save disk space', panel(h('p', {}, 'Useful when your repository has many folders but this server only needs some, for example "backend" and not "mobile-app". The other folders are then left out on this server. Nothing changes on GitHub.'), form(check('Keep only the folders my services use on this server', 'onlyServiceFolders', p.onlyServiceFolders), 'Save', patch('Saved. It applies from the next deploy.')))),
    section('Delete project', panel(h('p', {}, 'Stops its services and removes its files, domains, certificates, webhook and deploy key from this server and GitHub. Files your app saved on this server are deleted too. Databases and the repository itself are kept.'),
      btn('Delete project', () => confirmTyped(`Delete ${p.name}?`, 'This cannot be undone.', p.name, 'Delete project', async (confirm) => { await api('DELETE', `/projects/${p.id}`, { confirm }); go('#/'); }), 'danger'))),
  ];
}

// ---------- one service ----------

async function service(id, sid, tab) {
  const p = await api('GET', `/projects/${enc(id)}`);
  const s = p.services.find((x) => x.id === sid);
  if (!s) throw new Error('That service does not exist.');
  const app = s.type === 'app', base = `#/p/${p.id}/s/${s.id}`, path = `/projects/${p.id}/services/${s.id}`;
  const views = { logs: serviceLogs, env: serviceEnv, domain: serviceDomain, setup: serviceSetup };
  if (!views[tab]) tab = app ? 'logs' : 'domain';
  const power = async (action) => { await api('POST', `${path}/power`, { action }); toast({ start: 'Started', stop: 'Stopped', restart: 'Restarted' }[action]); render(); };
  const on = s.status.active || s.status.state === 'crashing';
  return [head(s.name, h('span', { class: 'row' }, badge(s.status.state), app && s.status.restarts > 0 && h('span', {}, `restarted itself ${s.status.restarts} times`), s.domains[0] && h('a', { href: `${s.ssl ? 'https' : 'http'}://${s.domains[0]}`, target: '_blank', rel: 'noopener' }, s.domains[0])),
    [s.deployed && btn([icon('terminal'), 'Terminal here'], () => openTerminal({ project: p.id, service: s.id })), app && s.deployed && on && btn('Restart', () => power('restart')), app && s.deployed && btn(on ? 'Stop' : 'Start', () => power(on ? 'stop' : 'start')), btn('Deploy now', () => deployNow(p), 'main')],
    [['Projects', '#/'], [p.name, `#/p/${p.id}`]]),
  tabs(base, [app && ['logs', 'Logs'], ['env', 'Environment'], !s.worker && ['domain', 'Domains'], ['setup', 'Setup']].filter(Boolean), tab),
  await views[tab](p, s, path)];
}

const serviceLogs = (p, s, path) => (s.deployed || p.deployments.length ? stream(`${path}/logs`) : h('p', { class: 'mute' }, 'Logs appear here after the first deploy.'));

async function serviceEnv(p, s, path) {
  const [{ env }, { databases: dbs }] = await Promise.all([api('GET', `${path}/env`), api('GET', '/databases').catch(() => ({ databases: [] }))]);
  const own = dbs.filter((d) => d.managed);
  const f = form([field('Environment variables', 'env', { type: 'area', mono: true, rows: 16, value: env, placeholder: 'NODE_ENV=production\nAPI_KEY=...', hint: 'One NAME=value per line, as in a .env file. You can paste a whole file. Kept on this server only and saved as .env in the service\'s folder.' })],
    'Save', async (d) => { const r = await api('PUT', `${path}/env`, d); toast(r.restarted ? `Saved ${r.count} variables and restarted ${s.name}` : s.deployed && s.type === 'static' ? 'Saved. Deploy again to build with the new values.' : `Saved ${r.count} variables`); });
  f.style.maxWidth = '820px';
  const add = (text) => { const t = f.elements.env; t.value = `${t.value.trimEnd()}${t.value.trim() ? '\n' : ''}${text}\n`; t.scrollTop = t.scrollHeight; t.focus(); };
  const pick = h('select', { 'aria-label': 'Database' }, own.map((d, i) => h('option', { value: i }, `${d.name} (${d.engine})`))); pick.style.width = 'auto';
  return [h('div', { class: 'row' }, own.length ? [pick, btn('Insert database login', async () => { const d = own[pick.value]; add((await api('GET', `/databases/${d.engine}/${enc(d.name)}`)).credentials.env); })] : h('a', { href: '#/db' }, 'Create a database'),
    btn('Insert a random key', () => { const b = crypto.getRandomValues(new Uint8Array(32)); add(`SECRET_KEY=${btoa(String.fromCharCode(...b))}`); })), h('br', {}), f,
  s.type === 'app' && h('p', { class: 'small mute' }, h('br', {}), `PORT=${s.port} is always set for you.`)];
}

async function serviceDomain(p, s, path) {
  const { host } = await api('GET', '/settings'), names = h('div', { class: 'names' });
  const add = (v) => { const row = h('div', { class: 'row' }, h('input', { value: v, class: 'mono', placeholder: names.children.length ? 'www.example.com' : 'example.com', 'aria-label': 'Domain', autocomplete: 'off', spellcheck: 'false' }), btn('Remove', () => { row.remove(); if (!names.children.length) add(''); }, 'sm')); names.append(row); return row; };
  for (const d of s.domains.length ? s.domains : ['']) add(d);
  return [h('div', { class: 'note' }, h('p', {}, 'First, at the company where you bought the domain, add an ', h('strong', {}, 'A record'), ` for each name pointing to this server's IP address${/^[\d.]+$/.test(host) ? `, ${host}` : ''}.`),
    h('p', {}, 'On Cloudflare, set the record to "DNS only" until the certificate has been issued.')),
  panel(form([h('div', { class: 'f' }, h('strong', { class: 'small' }, 'Domains'), names, h('div', {}, btn([icon('plus'), 'Add another domain'], () => { add('').querySelector('input').focus(); }, 'sm')), h('p', { class: 'small mute' }, 'All of these open this same service. Remove them all to take it off the internet.')),
    check('Use HTTPS with a free Let\'s Encrypt certificate that renews itself (this accepts their terms of service)', 'https', s.ssl || !s.domains.length)],
  'Apply', async (d) => { const domains = [...names.querySelectorAll('input')].map((i) => i.value.trim()).filter(Boolean).join('\n'); await jobDialog(await api('PUT', `${path}/domains`, { https: d.https, domains })); render(); }),
  s.domains.length > 0 && h('p', { class: s.ssl ? 'state ok' : 'state warn' }, s.ssl ? 'HTTPS is on' : 'This service is on plain HTTP'))];
}

const serviceSetup = (p, s, path) => [section(null, panel(form(serviceFields(p, s, true), 'Save', async (d) => { await api('PATCH', path, d); toast('Saved. Deploy to use the new settings.'); render(); }))),
  section('Remove service', panel(h('p', {}, 'Stops it and removes its domains and certificate. The project and its code stay.'),
    btn('Remove service', () => confirmTyped(`Remove ${s.name}?`, 'Its environment variables are deleted too.', s.name, 'Remove service', async () => { await api('DELETE', path); go(`#/p/${p.id}`); }), 'danger')))];
