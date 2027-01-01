// Python projects: recognising them, and preparing their libraries in a private folder (.venv) inside the service.
import { run, aptInstall } from './sys.js';

export const PY_FILES = ['requirements.txt', 'pyproject.toml', 'uv.lock', 'poetry.lock', 'Pipfile', 'Pipfile.lock', '.python-version'];
const MAINS = ['main.py', 'app.py', 'server.py', 'wsgi.py', 'asgi.py', 'api.py', 'run.py', 'bot.py', 'streamlit_app.py', 'app/main.py', 'app/__init__.py', 'src/main.py'];

export const hasPython = (files) => files.includes('manage.py') || files.some((f) => ['requirements.txt', 'pyproject.toml', 'Pipfile'].includes(f));

/** Makes `python`, `pip`, `gunicorn` and so on mean the service's own ones. Goes inside the project account's shell only. */
export const ACTIVATE = 'if [ -d .venv/bin ]; then export VIRTUAL_ENV="$PWD/.venv" PATH="$PWD/.venv/bin:$PATH"; fi';

/** `paths` are all files below the folder; `read` gives the text of one of them. */
export async function suggestPython(paths, read) {
  const text = async (f) => (paths.includes(f) ? read(f).catch(() => '') : '');
  const deps = (await Promise.all(['requirements.txt', 'pyproject.toml', 'Pipfile'].map(text))).join('\n').toLowerCase();
  const uses = (n) => new RegExp(`(^|["'\\s])${n}\\b`, 'm').test(deps);
  const web = (server, target) => (server === 'gunicorn' ? `gunicorn ${target} --bind 127.0.0.1:$PORT --workers 2` : `uvicorn ${target} --host 127.0.0.1 --port $PORT`);

  if (paths.includes('manage.py')) {
    const site = /DJANGO_SETTINGS_MODULE["'],\s*["']([\w.]+?)\.settings/.exec(await text('manage.py'))?.[1];
    const wsgi = [site && `${site.replaceAll('.', '/')}/wsgi.py`, ...paths.filter((p) => /^[\w/]+\/wsgi\.py$/.test(p))].find((p) => p && paths.includes(p));
    const settings = (await Promise.all(paths.filter((p) => /(^|\/)settings(\/\w+)?\.py$/.test(p)).slice(0, 5).map(text))).join('\n');
    return { label: 'Django app', start: wsgi ? web('gunicorn', wsgi.slice(0, -3).replaceAll('/', '.')) : 'python manage.py runserver 127.0.0.1:$PORT --noreload',
      build: /^\s*STATIC_ROOT\s*=/m.test(settings) ? 'python manage.py collectstatic --noinput' : '', release: 'python manage.py migrate --noinput' };
  }

  let first = '';
  for (const f of MAINS) {
    const code = await text(f);
    if (!code.trim()) continue;
    if (f !== 'app/__init__.py') first ||= f;
    const module = f.replace(/(\/__init__)?\.py$/, '').replaceAll('/', '.');
    const made = (cls) => new RegExp(`^(\\w+)\\s*(?::[^=\\n]+)?=\\s*(?:\\w+\\.)?${cls}\\(`, 'm').exec(code)?.[1];
    if (/^\s*(import|from) streamlit\b/m.test(code)) return { label: 'Streamlit app', start: `streamlit run ${f} --server.port $PORT --server.address 127.0.0.1 --server.headless true` };
    const fast = made('(?:FastAPI|Starlette|Litestar)'), flask = made('Flask');
    if (fast) return { label: 'FastAPI app', start: web('uvicorn', `${module}:${fast}`) };
    if (flask) return { label: 'Flask app', start: web('gunicorn', `${module}:${flask}`) };
    if (/^def create_app\(\s*\)/m.test(code) && uses('flask')) return { label: 'Flask app', start: web('gunicorn', `"${module}:create_app()"`) };
  }
  const site = ['django', 'flask', 'fastapi', 'starlette', 'aiohttp', 'tornado', 'sanic', 'bottle', 'dash', 'gradio', 'streamlit'].some(uses);
  const bot = !site && ['python-telegram-bot', 'aiogram', 'pytelegrambotapi', 'telethon', 'pyrogram', 'discord(?:\\.py)?', 'py-cord', 'nextcord', 'slack[-_]bolt', 'celery', 'rq', 'apscheduler'].some(uses);
  return { label: bot ? 'Python bot or worker' : 'Python app', start: `python ${first || 'main.py'}`, worker: bot };
}

/** Which command installs the libraries. `has` tells whether a file is in the service's folder. */
export function pythonInstall(has, start) {
  const tool = (name) => `{ [ -x ~/tools/bin/${name} ] || { python3 -m venv ~/tools && ~/tools/bin/pip install -q ${name}; }; }`;
  const uv = has('uv.lock');
  let cmd;
  if (uv) cmd = `${tool('uv')} && ~/tools/bin/uv sync --frozen --no-dev`;
  else if (has('poetry.lock')) cmd = `${tool('poetry')} && POETRY_VIRTUALENVS_IN_PROJECT=true ~/tools/bin/poetry install --only main --no-root --no-interaction`;
  else if (has('requirements.txt')) cmd = 'python3 -m venv .venv && .venv/bin/pip install -r requirements.txt';
  else if (has('Pipfile')) cmd = `${tool('pipenv')} && PIPENV_VENV_IN_PROJECT=1 PIPENV_IGNORE_VIRTUALENVS=1 ~/tools/bin/pipenv ${has('Pipfile.lock') ? 'sync' : 'install'}`;
  else if (has('pyproject.toml')) cmd = 'python3 -m venv .venv && .venv/bin/pip install .';
  else return '';
  // Many projects leave the web server out of their list of libraries.
  const server = /^(gunicorn|uvicorn)\b/.exec(start ?? '')?.[1];
  if (server) cmd += ` && { [ -x .venv/bin/${server} ] || ${uv ? `~/tools/bin/uv pip install ${server}` : `{ .venv/bin/python -m ensurepip -q; .venv/bin/python -m pip install ${server}; }`}; }`;
  return cmd;
}

/** Ubuntu comes with Python, but without what is needed to install libraries. */
let ready = false;
const PACKAGES = ['python3', 'python3-venv', 'python3-dev', 'build-essential', 'libpq-dev', 'pkg-config'];
export async function pythonReady() {
  if (ready) return true;
  const r = await run('dpkg-query', ['-W', '-f', '${db:Status-Status}\n', ...PACKAGES], { allowFail: true });
  ready = r.code === 0 && r.out.split('\n').filter((l) => l === 'installed').length >= PACKAGES.length;
  return ready;
}
export async function preparePython(job) {
  if (await pythonReady()) return;
  job.step('Installing Python tools (only the first time)');
  await aptInstall(PACKAGES, job.write);
  ready = true;
}
