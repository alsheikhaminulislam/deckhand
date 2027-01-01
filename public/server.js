// The Server and Settings pages.
import { h, icon, api, render, head, section, panel, facts, grid, badge, toast, btn, field, form, dialog, confirmClick, jobDialog, clean, bytes, ago } from './ui.js';

const usage = (s) => [['Processor', `${Math.round((s.load / s.cores) * 100)}%`, s.load / s.cores], ['Memory', `${bytes(s.memory.used)} of ${bytes(s.memory.total)}`, s.memory.used / s.memory.total], ['Disk', `${bytes(s.disk.used)} of ${bytes(s.disk.total)}`, s.disk.used / s.disk.total]];

export async function serverPage() {
  const s = await api('GET', '/server');
  const open = s.ports.filter((p) => p.public && ![22, 80, 443].includes(p.port) && p.program !== 'sshd');
  return [head(s.hostname, `Up ${Math.floor(s.uptime / 86400)} days`),
    section(null, facts(usage(s)),
      !s.memory.swap && s.memory.total < 2.2e9 && h('p', { class: 'warn' }, 'This server has little memory and no swap, so large builds may be stopped halfway.')),
    section('Firewall', panel(s.firewall === 'on' ? h('p', { class: 'state ok' }, 'On') : s.firewall === 'missing' ? h('p', { class: 'warn' }, 'The ufw firewall is not installed.')
      : [h('p', { class: 'warn' }, 'Off. Anything your apps open can be reached from the internet directly.'), btn('Turn on', () => confirmClick('Turn on the firewall?', `SSH, web traffic and this panel stay open. Everything else is closed${open.length ? `, including ports now open to the internet: ${open.map((p) => p.port).join(', ')} (the panel's own port stays open)` : ''}.`, 'Turn on', async () => { await api('POST', '/server/firewall'); toast('The firewall is on'); render(); }))])),
    section('System services', h('div', { class: 'list' }, s.services.map((x) => h('div', { class: 'item' }, h('strong', {}, x.name), badge(x.active ? 'running' : 'stopped'), btn(x.active ? 'Restart' : 'Start', async () => { await api('POST', '/server/restart', { unit: x.unit }); toast(`${x.name} restarted`); render(); }, 'sm'))))),
    s.pm2.length > 0 && section('Apps run by PM2', h('p', { class: 'mute' }, 'These were set up outside DeckPanel. They keep working as before.'), h('div', { class: 'list' }, s.pm2.map((a) => h('div', { class: 'item' }, h('div', {}, h('strong', {}, a.name), h('div', { class: 'small mute' }, a.cwd)), h('div', { class: 'small' }, badge(a.status === 'online' ? 'running' : 'stopped', a.status), h('div', { class: 'mute' }, `${bytes(a.memory)}, ${a.restarts} restarts`)),
      h('div', { class: 'row' }, (a.status === 'online' ? ['restart', 'stop'] : ['start']).map((act) => btn(act[0].toUpperCase() + act.slice(1), async () => { await api('POST', '/server/pm2', { id: a.id, action: act }); render(); }, 'sm'))))))),
    portSection(s),
    infoSection(s)];
}

function portSection(s) {
  const fw = s.firewall === 'on';
  const set = async (port, open) => { await api('POST', '/server/port', { port, open }); toast(open ? `Port ${port} is open` : `Port ${port} is closed`); render(); };
  const action = (p) => h('div', { class: 'row' },
    p.service && h('a', { class: 'btn sm', href: `#/p/${p.service.project}/s/${p.service.id}/setup` }, 'Change port'),
    fw && p.public && !p.fixed && (p.allowed ? btn('Close', () => set(p.port, false), 'sm') : btn('Open', () => confirmClick(`Open port ${p.port}?`, `Anybody on the internet can then reach ${p.program || 'the program'} on this port.`, 'Open', () => set(p.port, true)), 'sm')));
  const reach = (p) => (!p.public ? 'This server only' : !fw || p.allowed ? 'Anywhere' : 'Blocked by the firewall');
  return section('Ports in use', grid(['Port', 'Program', 'Used by', 'Reachable from', ''], s.ports.map((p) => [String(p.port), p.program, p.service?.name ?? (p.fixed ? 'Keeps this server reachable' : ''), reach(p), action(p)])),
    h('br', {}),
    fw ? h('div', {}, s.openUnused.length > 0 && h('p', {}, 'Open in the firewall, but nothing uses them: ', s.openUnused.map((n) => [btn(`Close ${n}`, () => set(n, false), 'sm'), ' '])),
      h('div', { class: 'row' }, btn('Open another port', () => { const d = dialog('Open a port', form(field('Port', 'port', { type: 'number', min: 1, max: 65535, required: true, hint: 'Lets the internet reach this port. Websites do not need this: they use 80 and 443, which are open already.' }), 'Open', async (x) => { d.close(); await set(Number(x.port), true); }), h('p', {}), btn('Cancel', () => d.close())); }, 'sm')))
      : h('p', { class: 'small mute' }, 'Turn on the firewall above to open and close ports here.'));
}

function infoSection(s) {
  const a = s.about, line = (k, v) => v && h('div', { class: 'detail' }, h('span', {}, k), h('span', {}, v), h('span', {}));
  return section('About this server', a.rebootNeeded && h('div', { class: 'note' }, 'Ubuntu installed updates that need a restart of the server. Your projects start again by themselves.'), h('div', { class: 'list' },
    line('System', a.system), line('Type', a.virt ? `Virtual server (${a.virt})` : ''), line('Kernel', `${a.kernel}, ${a.arch}`), line('Processor', `${a.cpu || 'Unknown'}, ${s.cores} core${s.cores > 1 ? 's' : ''}`),
    line('Memory', `${bytes(s.memory.total)}${s.memory.swap ? ` and ${bytes(s.memory.swap)} swap` : ', no swap'}`), line('Disk', bytes(s.disk.total)), line('Time zone', a.zone),
    a.versions.map(([k, v]) => line(k, v))));
}

const TESTS = { passed: ['ok', 'The tests on GitHub passed.'], failed: ['bad', 'The tests on GitHub failed for this version. Better not install it.'], running: ['warn', 'The tests on GitHub are still running. Better wait for them.'], unknown: ['mute', ''] };

function updateSection(s) {
  const out = h('div', {}); out.style.marginBottom = '10px';
  const check = async () => {
    const u = await api('GET', '/update');
    if (!u.changes.length) { out.replaceChildren(h('p', { class: 'ok' }, 'You have the newest version.')); return; }
    const [cls, text] = TESTS[u.tests];
    out.replaceChildren(h('p', {}, h('strong', {}, `${u.changes.length === 30 ? 'At least 30' : u.changes.length} new change${u.changes.length > 1 ? 's' : ''}`)),
      h('ul', {}, u.changes.map((c) => h('li', {}, c.message, ' ', h('code', { class: 'mute' }, c.commit)))), text && h('p', { class: cls }, text),
      btn('Update the panel', () => confirmClick('Update the panel?', `The panel restarts and you sign in again. Open terminals are closed. Your projects, sites and databases keep running. ${text}`, 'Update', async () => { await api('POST', '/update'); watchUpdate(); }), u.tests === 'passed' || u.tests === 'unknown' ? 'main' : ''));
  };
  const look = btn('Check again', check);
  out.append(h('p', { class: 'state busy warn' }, 'Looking for updates'));
  check().catch((e) => out.replaceChildren(h('p', { class: 'mute' }, e.message)));
  return section('Panel version', panel(
    h('p', {}, h('strong', {}, `DeckPanel ${s.version}`), s.commit && h('span', { class: 'mute' }, `, ${s.commit}${s.versionDate ? ` from ${new Date(s.versionDate).toLocaleDateString()}` : ''}`)),
    s.lastUpdate === 'undone' && h('p', { class: 'bad' }, 'The last update did not start, so the previous version was put back.'),
    s.lastUpdate === 'broken' && h('p', { class: 'bad' }, 'The last update failed, and the previous version could not be put back completely.'),
    s.lastUpdate === 'failed' && h('p', { class: 'bad' }, 'The last update could not be downloaded.'),
    s.changes?.length > 0 && h('details', {}, h('summary', {}, s.fromUpdate ? 'What the last update changed' : 'Latest changes in this version'), h('div', {}, h('ul', {}, s.changes.map((c) => h('li', {}, c.message, ' ', h('code', { class: 'mute' }, c.commit)))))),
    out, look, h('p', { class: 'small mute' }, h('br', {}), 'DeckPanel also looks by itself every half hour and shows "Update" next to Settings when there is something new.')));
}

async function watchUpdate() {
  const log = h('pre', { class: 'log' }), status = h('p', { class: 'state busy warn' }, 'Updating. This usually takes under a minute.');
  const d = dialog('Updating the panel', status, log);
  d.style.maxWidth = '880px';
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
  status.className = 'state bad'; status.textContent = 'The panel has not come back yet. Run "deckpanel logs" on the server to see why.';
}

// GitHub fills in its form from these. It has no option for the repository choice.
const TOKEN_PAGE = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'DeckPanel', description: 'Lets DeckPanel list repositories, add read-only deploy keys and create webhooks.',
  expires_in: 'none', administration: 'write', repository_hooks: 'write' })}`;

const LANG = { node: 'Node.js', python: 'Python' };
const PYTHONS = ['3.14', '3.13', '3.12', '3.11', '3.10', '3.9'];

/** One language: what runs now, every version on the server, and adding another. */
function runtimeSection(kind, r) {
  const name = LANG[kind], now = r.installed.find((v) => v.line === r.default);
  const work = async (path, body) => { await jobDialog(await api('POST', `/runtimes/${kind}${path}`, body)); render(); };
  const choose = (line, version) => {
    const set = async (redeploy) => { const a = await api('POST', `/runtimes/${kind}/default`, { line, redeploy }); d.close(); toast(a.deploying.length ? `Saved. Deploying ${a.deploying.join(', ')}` : 'Saved'); render(); };
    const d = dialog(`Use ${name} ${version}?`, h('p', {}, `${name} services without a version of their own will use it. Each one switches when it is deployed, and its libraries are installed again. If a build fails, the version it has now stays.`),
      h('div', { class: 'row' }, btn('Use it and deploy now', () => set(true), 'main'), btn('Use it from the next deploy', () => set(false)), btn('Cancel', () => d.close())));
  };
  const row = (line, version, about, uses) => h('div', { class: 'item' }, h('div', {}, h('strong', {}, `${name} ${version || 'not installed'}`), h('div', { class: 'small mute' }, about)),
    h('div', { class: 'small mute' }, uses?.length ? `Used by ${uses.join(', ')}` : ''),
    h('div', { class: 'row' }, line === r.default ? badge('live', 'In use') : version && btn('Use this', () => choose(line, version), 'sm'),
      line && btn('Update', () => work('', { line }), 'sm'),
      line && line !== r.default && btn('Remove', () => confirmClick(`Remove ${name} ${version}?`, 'You can add it again later.', 'Remove', async () => { await api('POST', `/runtimes/${kind}/delete`, { line }); render(); }), 'sm danger')));
  const add = async () => {
    const have = new Set(r.installed.map((v) => v.line));
    const list = (kind === 'node' ? (await api('GET', '/runtimes/node/available')).map((v) => [v.line, `Node.js ${v.version}${v.lts ? ' (long-term)' : ' (newest)'}${v.old ? ', no longer updated' : ''}`]) : PYTHONS.map((v) => [v, `Python ${v}`])).filter(([v]) => !have.has(v));
    if (!list.length) { toast('Every version is already here.'); return; }
    const d = dialog(`Add a ${name} version`, form(field('Version', 'line', { options: list }), 'Add', async (x) => { d.close(); await work('', x); }), h('p', {}), btn('Cancel', () => d.close()));
  };
  return section(name, panel(h('p', {}, 'In use now: ', h('strong', {}, `${name} ${now?.version ?? (r.server || 'not installed')}`), '. A service can also have its own version, under Setup.')),
    h('div', { class: 'list' }, row('', r.server, 'Came with this server'), r.installed.map((v) => row(v.line, v.version, 'Added by DeckPanel', v.uses))),
    kind === 'python' && !r.ready && h('p', { class: 'warn' }, 'Python is not fully set up for projects yet. The first Python deploy does it, or you can do it now.'),
    h('div', { class: 'row' }, btn([icon('plus'), 'Add a version'], add), kind === 'python' && !r.ready && btn('Set up Python now', () => work('/setup'))));
}

export async function settings() {
  const [s, versions] = await Promise.all([api('GET', '/settings'), api('GET', '/runtimes')]);
  const put = (msg) => async (d) => { await api('PUT', '/settings', d); toast(msg); render(); };
  return [head('Settings'),
    updateSection(s), runtimeSection('node', versions.node), runtimeSection('python', versions.python),
    section('GitHub', panel(s.githubLogin ? [h('p', { class: 'state ok' }, `Connected as ${s.githubLogin}`), h('br', {}), btn('Disconnect', () => put('Disconnected')({ githubToken: '' }))]
      : [h('p', {}, 'With a token, DeckPanel lists your repositories and adds deploy keys and webhooks for you.'),
        h('ol', {}, h('li', {}, h('a', { href: TOKEN_PAGE, target: '_blank', rel: 'noopener' }, 'Open the token page on GitHub'), '. The name, description, permissions and expiry (never) are already filled in.'),
          h('li', {}, 'Under "Repository access", choose which repositories DeckPanel may use. Choosing only the ones you need is safer.'),
          h('li', {}, 'Press "Generate token", copy it and paste it here. It never expires, so delete it on GitHub if you stop using DeckPanel.')),
        form(field('GitHub token', 'githubToken', { type: 'password', required: true, autocomplete: 'off' }), 'Connect', put('Connected to GitHub'))])),
    section('Panel address', panel(h('p', {}, s.panel?.ssl ? ['The panel is at ', h('a', { href: `https://${s.panel.domain}` }, `https://${s.panel.domain}`), '.'] : 'Give the panel its own domain to get rid of the browser\'s certificate warning. Point an A record at this server first. The certificate comes from Let\'s Encrypt; applying accepts their terms of service.'),
      form(field('Domain', 'domain', { value: s.panel?.domain ?? '', mono: true, placeholder: 'panel.example.com', hint: `The panel also stays available at the server's IP address on port ${s.port}.` }), 'Apply', async (d) => { await jobDialog(await api('PUT', '/settings/panel-domain', d)); render(); }))),
    section('Certificate email', panel(form(field('Email', 'email', { type: 'email', value: s.email, hint: 'Optional. Given to Let\'s Encrypt when certificates are requested.' }), 'Save', put('Saved')))),
    section('Password', panel(form([field('Current password', 'current', { type: 'password', required: true, autocomplete: 'current-password' }), field('New password', 'next', { type: 'password', required: true, minlength: 12, autocomplete: 'new-password', hint: 'At least 12 characters. Other signed-in browsers are signed out.' })], 'Change password', async (d, f) => { await api('POST', '/password', d); f.reset(); toast('Password changed'); })))];
}

