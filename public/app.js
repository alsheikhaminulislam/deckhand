// Frame, navigation and sign-in. Each area of the panel has its own file.
import { h, api, icon, btn, field, form, closers, toast } from './ui.js';
import { toggleTerminal, forget } from './terminal.js';
import { projects, newProject, project } from './projects.js';
import { databases, database } from './databases.js';
import { serverPage, settings } from './server.js';

const root = document.getElementById('app');
const NAV = [['#/', 'Projects', 'projects', ['', 'new', 'p']], ['#/db', 'Databases', 'db', ['db']], ['#/server', 'Server', 'server', ['server']], ['#/settings', 'Settings', 'settings', ['settings']]];
let main;

function switchTheme() {
  const el = document.documentElement, dark = (el.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
  el.dataset.theme = dark ? 'light' : 'dark';
  localStorage.setItem('theme', el.dataset.theme);
}
const named = (b, label) => { b.setAttribute('aria-label', label); b.title = label; return b; };

function frame(section) {
  if (!main?.isConnected) {
    main = h('main', {});
    root.replaceChildren(h('div', { class: 'shell' },
      h('div', { class: 'topbar' }, h('a', { class: 'brand', href: '#/' }, h('img', { src: '/icon.svg', alt: '' }), 'Deckhand'),
        named(btn([icon('terminal'), h('span', { class: 'label' }, 'Terminal')], toggleTerminal, 'sm'), 'Open or hide the terminal (Ctrl+`)'),
        named(btn([icon('theme')], switchTheme, 'ghost'), 'Light or dark'),
        named(btn([icon('out')], async () => { await api('POST', '/logout'); showLogin(); }, 'ghost'), 'Sign out')),
      h('nav', { class: 'side', 'aria-label': 'Main' }, NAV.map(([href, label, pic]) => h('a', { href }, icon(pic), label))), main));
  }
  root.querySelectorAll('nav.side a').forEach((a, i) => (NAV[i][3].includes(section) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
}

const PAGES = { '': projects, new: newProject, p: project, db: (...a) => (a.length ? database(...a) : databases()), server: serverPage, settings };
let turn = 0;
export async function render() {
  const mine = ++turn;
  [...closers].forEach((c) => c());
  const [page = '', ...args] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  try {
    const view = await (PAGES[page] ?? projects)(...args);
    if (mine !== turn) return;
    frame(page); main.replaceChildren(...[view].flat(Infinity).filter(Boolean));
  } catch (e) {
    if (mine !== turn || e.status === 401) return;
    frame(page); main.replaceChildren(h('h1', {}, 'This page could not be loaded'), h('p', { class: 'err' }, e.message), h('br', {}), btn('Try again', render));
  }
}
addEventListener('hashchange', () => { main?.scrollTo(0, 0); render(); });
addEventListener('rerender', render);
addEventListener('signed-out', () => showLogin());
addEventListener('keydown', (e) => { if (e.ctrlKey && e.code === 'Backquote' && main?.isConnected) { e.preventDefault(); Promise.resolve(toggleTerminal()).catch((x) => toast(x.message)); } });

function showLogin() {
  turn++; [...closers].forEach((c) => c()); forget(); document.querySelectorAll('dialog').forEach((d) => d.remove());
  const f = form([h('div', {}, h('img', { src: '/icon.svg', alt: '' }), h('h1', {}, 'Sign in to Deckhand')), field('Password', 'password', { type: 'password', autocomplete: 'current-password', required: true, hint: 'Forgot it? Run "deckhand reset-password" on the server.' })],
    'Sign in', async (d) => { await api('POST', '/login', d); await render(); });
  root.replaceChildren(h('div', { class: 'login' }, f));
  f.elements.password.focus();
}

api('GET', '/session').then(render).catch((e) => (e.status === 401 ? null : showLogin()));
