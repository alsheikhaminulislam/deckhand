// Frame, navigation and sign-in. Each area of the panel has its own file.
import { h, api, icon, btn, field, form, closers } from './ui.js';
import { toggleTerminal, forget, warmUp } from './terminal.js';
import { BRAND } from './brand.js';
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

const maker = () => h('a', { href: BRAND.link, target: '_blank', rel: 'noopener' }, BRAND.name);
const footer = () => h('footer', { class: 'maker' }, h('div', { class: 'who' }, h('img', { src: '/brand-icon', alt: '', width: 36, height: 36 }), h('div', {}, h('strong', {}, BRAND.name), h('div', {}, 'DeckPanel'))),
  h('div', { class: 'legal' }, h('div', {}, 'DeckPanel is powered by ', maker()), h('div', {}, `\u00a9 ${new Date().getFullYear()} ${BRAND.name}. All rights reserved.`)));

/** A small mark on Settings when a new panel version is waiting. */
async function lookForNews() {
  const s = await api('GET', '/session').catch(() => null), link = root.querySelector('nav.main a[href="#/settings"]');
  link?.querySelector('.new')?.remove();
  if (s?.updates) link?.append(h('span', { class: 'new' }, 'Update'));
}
setInterval(() => { if (main?.isConnected && !document.hidden) lookForNews(); }, 10 * 60_000);

function frame(section) {
  if (!main?.isConnected) {
    main = h('main', {});
    root.replaceChildren(h('div', { class: 'shell' },
      h('div', { class: 'topbar' }, h('a', { class: 'brand', href: '#/' }, h('img', { src: '/icon.svg', alt: '' }), 'DeckPanel'),
        h('nav', { class: 'main', 'aria-label': 'Main' }, NAV.map(([href, label, pic]) => h('a', { href }, icon(pic), label))),
        h('div', { class: 'tools' }, named(h('button', { type: 'button', class: 'btn sm', onclick: toggleTerminal }, icon('terminal'), h('span', { class: 'label' }, 'Terminal')), 'Open or hide the terminal (Ctrl+`)'),
        named(btn([icon('theme')], switchTheme, 'ghost'), 'Light or dark'),
        named(btn([icon('out')], async () => { await api('POST', '/logout'); showLogin(); }, 'ghost'), 'Sign out'))), main));
    lookForNews(); setTimeout(warmUp, 300);
  }
  root.querySelectorAll('nav.main a').forEach((a, i) => (NAV[i][3].includes(section) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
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
    frame(page); main.replaceChildren(h('div', { class: 'page' }, [view]), footer());
  } catch (e) {
    if (mine !== turn || e.status === 401) return;
    frame(page); main.replaceChildren(h('h1', {}, 'This page could not be loaded'), h('p', { class: 'err' }, e.message), h('br', {}), btn('Try again', render), footer());
  }
}
addEventListener('hashchange', () => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); main?.scrollTo(0, 0); render(); });
addEventListener('rerender', render);
addEventListener('signed-out', () => showLogin());
addEventListener('keydown', (e) => { if (e.ctrlKey && e.code === 'Backquote' && main?.isConnected) { e.preventDefault(); Promise.resolve(toggleTerminal()); } });

function showLogin() {
  turn++; [...closers].forEach((c) => c()); forget(); document.querySelectorAll('dialog').forEach((d) => d.remove());
  const f = form([h('div', {}, h('img', { src: '/icon.svg', alt: '' }), h('h1', {}, 'Sign in to DeckPanel')), field('Password', 'password', { type: 'password', autocomplete: 'current-password', required: true, hint: 'Forgot it? Run "deckpanel reset-password" on the server.' })],
    'Sign in', async (d) => { await api('POST', '/login', d); await render(); });
  root.replaceChildren(h('div', { class: 'login' }, f, footer()));
  f.elements.password.focus();
}

api('GET', '/session').then(render).catch((e) => (e.status === 401 ? null : showLogin()));
