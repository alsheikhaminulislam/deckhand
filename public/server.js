// The Server and Settings pages.
import { h, api, go, render, head, section, panel, facts, grid, badge, icon, toast, btn, field, form, dialog, confirmClick, jobDialog, clean, bytes, ago } from './ui.js';
import { usage } from './projects.js';
import { openTerminal } from './terminal.js';

export async function serverPage() {
  const s = await api('GET', '/server');
  const open = s.ports.filter((p) => p.public && ![22, 80, 443].includes(p.port) && p.program !== 'sshd');
  return [head(s.hostname, `Up ${Math.floor(s.uptime / 86400)} days`, btn([icon('terminal'), 'Open terminal'], () => openTerminal({}))),
    section(null, facts(usage(s)),
      !s.memory.swap && s.memory.total < 2.2e9 && h('p', { class: 'warn' }, 'This server has little memory and no swap, so large builds may be stopped halfway.')),
    section('Firewall', panel(s.firewall === 'on' ? h('p', { class: 'state ok' }, 'On') : s.firewall === 'missing' ? h('p', { class: 'warn' }, 'The ufw firewall is not installed.')
      : [h('p', { class: 'warn' }, 'Off. Anything your apps open can be reached from the internet directly.'), btn('Turn on', () => confirmClick('Turn on the firewall?', `SSH, web traffic and this panel stay open. Everything else is closed${open.length ? `, including ports now open to the internet: ${open.map((p) => p.port).join(', ')} (the panel's own port stays open)` : ''}.`, 'Turn on', async () => { await api('POST', '/server/firewall'); toast('The firewall is on'); render(); }))])),
    section('System services', h('div', { class: 'list' }, s.services.map((x) => h('div', { class: 'item' }, h('strong', {}, x.name), badge(x.active ? 'running' : 'stopped'), btn(x.active ? 'Restart' : 'Start', async () => { await api('POST', '/server/restart', { unit: x.unit }); toast(`${x.name} restarted`); render(); }, 'sm'))))),
    s.pm2.length > 0 && section('Apps run by PM2', h('p', { class: 'mute' }, 'These were set up outside Deckhand. They keep working as before.'), h('div', { class: 'list' }, s.pm2.map((a) => h('div', { class: 'item' }, h('div', {}, h('strong', {}, a.name), h('div', { class: 'small mute' }, a.cwd)), h('div', { class: 'small' }, badge(a.status === 'online' ? 'running' : 'stopped', a.status), h('div', { class: 'mute' }, `${bytes(a.memory)}, ${a.restarts} restarts`)),
      h('div', { class: 'row' }, (a.status === 'online' ? ['restart', 'stop'] : ['start']).map((act) => btn(act[0].toUpperCase() + act.slice(1), async () => { await api('POST', '/server/pm2', { id: a.id, action: act }); render(); }, 'sm'))))))),
    section('Ports in use', grid(['Port', 'Program', 'Reachable from'], s.ports.map((p) => [String(p.port), p.program, p.public ? (s.firewall === 'on' ? 'Anywhere the firewall allows' : 'Anywhere') : 'This server only']))),
    h('p', { class: 'small mute' }, `Node.js ${s.node}`)];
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
      btn('Update the panel', () => confirmClick('Update the panel?', `The panel restarts and you sign in again. Open terminals are closed. Your projects, sites and databases keep running. ${text}`, 'Update', async () => { await api('POST', '/update'); watchUpdate(); }), u.tests === 'passed' || u.tests === 'unknown' ? 'main' : ''));
  });
  return section('Panel version', panel(
    h('p', {}, h('strong', {}, `Deckhand ${s.version}`), s.commit && h('span', { class: 'mute' }, `, ${s.commit}${s.versionDate ? ` from ${new Date(s.versionDate).toLocaleDateString()}` : ''}`)),
    s.lastUpdate === 'undone' && h('p', { class: 'bad' }, 'The last update did not start, so the previous version was put back.'),
    s.lastUpdate === 'broken' && h('p', { class: 'bad' }, 'The last update failed, and the previous version could not be put back completely.'),
    s.lastUpdate === 'failed' && h('p', { class: 'bad' }, 'The last update could not be downloaded.'),
    s.changes?.length > 0 && h('details', {}, h('summary', {}, s.fromUpdate ? 'What the last update changed' : 'Latest changes in this version'), h('div', {}, h('ul', {}, s.changes.map((c) => h('li', {}, c.message, ' ', h('code', { class: 'mute' }, c.commit)))))),
    h('p', {}, 'After you push new panel code to GitHub, install it from here.'), look, h('br', {}), out));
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
  status.className = 'state bad'; status.textContent = 'The panel has not come back yet. Run "deckhand logs" on the server to see why.';
}

// GitHub fills in its form from these. It has no option for the repository choice.
const TOKEN_PAGE = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'Deckhand panel', description: 'Lets the Deckhand server panel list repositories, add read-only deploy keys and create webhooks.',
  expires_in: 'none', administration: 'write', repository_hooks: 'write' })}`;

export async function settings() {
  const s = await api('GET', '/settings');
  const put = (msg) => async (d) => { await api('PUT', '/settings', d); toast(msg); render(); };
  return [head('Settings'),
    updateSection(s),
    section('GitHub', panel(s.githubLogin ? [h('p', { class: 'state ok' }, `Connected as ${s.githubLogin}`), h('br', {}), btn('Disconnect', () => put('Disconnected')({ githubToken: '' }))]
      : [h('p', {}, 'With a token, Deckhand lists your repositories and adds deploy keys and webhooks for you.'),
        h('ol', {}, h('li', {}, h('a', { href: TOKEN_PAGE, target: '_blank', rel: 'noopener' }, 'Open the token page on GitHub'), '. The name, description, permissions and expiry (never) are already filled in.'),
          h('li', {}, 'Under "Repository access", choose which repositories Deckhand may use. Choosing only the ones you need is safer.'),
          h('li', {}, 'Press "Generate token", copy it and paste it here. It never expires, so delete it on GitHub if you stop using Deckhand.')),
        form(field('GitHub token', 'githubToken', { type: 'password', required: true, autocomplete: 'off' }), 'Connect', put('Connected to GitHub'))])),
    section('Panel address', panel(h('p', {}, s.panel?.ssl ? ['The panel is at ', h('a', { href: `https://${s.panel.domain}` }, `https://${s.panel.domain}`), '.'] : 'Give the panel its own domain to get rid of the browser\'s certificate warning. Point an A record at this server first. The certificate comes from Let\'s Encrypt; applying accepts their terms of service.'),
      form(field('Domain', 'domain', { value: s.panel?.domain ?? '', mono: true, placeholder: 'panel.example.com', hint: `The panel also stays available at the server's IP address on port ${s.port}.` }), 'Apply', async (d) => { await jobDialog(await api('PUT', '/settings/panel-domain', d)); render(); }))),
    section('Certificate email', panel(form(field('Email', 'email', { type: 'email', value: s.email, hint: 'Optional. Given to Let\'s Encrypt when certificates are requested.' }), 'Save', put('Saved')))),
    section('Password', panel(form([field('Current password', 'current', { type: 'password', required: true, autocomplete: 'current-password' }), field('New password', 'next', { type: 'password', required: true, minlength: 12, autocomplete: 'new-password', hint: 'At least 12 characters. Other signed-in browsers are signed out.' })], 'Change password', async (d, f) => { await api('POST', '/password', d); f.reset(); toast('Password changed'); })))];
}

