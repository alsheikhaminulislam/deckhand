# DeckPanel

A small control panel for your own VPS. Install it once, then add projects from the browser instead of typing the same setup commands for each one.

- **Projects from GitHub.** Public or private. One repository can hold several services, such as an API and a website.
- **Node.js, Python and plain websites.** Next.js, Express, Vite, Django, Flask, FastAPI, Streamlit, bots and workers.
- **Update on push.** Each push to your branch is downloaded, built and started. If a build fails, the old version keeps running. You can go back to an earlier version.
- **Always on.** Apps restart after a crash and start again after a reboot (systemd does the job PM2 does).
- **Environment variables** for each service, edited in the browser.
- **Domains and HTTPS.** Nginx sites and free Let's Encrypt certificates that renew themselves.
- **Databases.** PostgreSQL and MySQL: create databases and tables, add and change rows and columns, run SQL, back up on a schedule, restore, or upload a backup file.
- **Terminal, logs and firewall.** A root terminal in the browser, live logs, and ports you can open or close.

Works on Ubuntu 22.04 and 24.04. Debian 12 should work too but is not tested.

## Install

You need a server with **Ubuntu 22.04 or 24.04**. AlmaLinux, Rocky and CentOS do not work. `grep PRETTY_NAME /etc/os-release` shows what a server runs.

**1. Connect from your computer**, with your server's IP address:

```bash
ssh root@YOUR_SERVER_IP
```

**2. Update Ubuntu** and let it finish. A new server often has a few hundred updates waiting. This keeps the SSH settings your provider made, so it does not stop to ask about them:

```bash
apt update && DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a UCF_FORCE_CONFFOLD=1 apt -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade
```

**3. Install DeckPanel.** Paste it as one line; each part runs only if the one before it worked:

```bash
apt install -y git && { [ -d /opt/deckhand ] || git clone https://github.com/alsheikhaminulislam/deckhand.git /opt/deckhand; } && bash /opt/deckhand/install.sh
```

The last lines show the panel's address and your password. Save the password.

**4. Open the address.** The browser warns about the certificate because the server made it itself: choose **Advanced**, then continue. To remove the warning, give the panel a domain under **Settings**.

**5. Turn on the firewall** on the **Server** page, if it is off.

It is safe on a server that is already in use. Existing Nginx sites, PM2 apps and databases are left alone.

### If something goes wrong

| You see | What to do |
|---|---|
| `apt: command not found` | The server does not run Ubuntu. Reinstall it with Ubuntu 24.04 from your provider's website. This erases the server. |
| `REMOTE HOST IDENTIFICATION HAS CHANGED` | Normal after you reinstall a server. On your computer, run `ssh-keygen -R YOUR_SERVER_IP` and connect again. If you did not reinstall it, do not connect; ask your provider. |
| `Waiting for cache lock` | Another update is running. Wait a few minutes. If it does not end, see below. |
| The page does not open | Allow port 8787 in your provider's firewall. `deckpanel status` shows whether the panel runs. |
| `syntax error` in a PostgreSQL migration that works on your computer | The server's PostgreSQL may be older than yours. Run `deckpanel upgrade-postgres`. |

**When the cache lock does not go away,** an earlier update may be waiting for an answer. Do not reboot or delete the lock file. See what it is waiting for:

```bash
ps -eo pid,etime,args --forest | grep -E 'apt|dpkg|ucf' | grep -v grep; tail -n 15 /var/log/apt/term.log
```

If it asks about `sshd_config`, answer `2` (keep the local version) in the window where the update runs. If that window is gone, press Ctrl + C in the waiting one and run this. Keep your SSH window open until it says `ALL CLEAR`:

```bash
pkill -f openssh-server.postinst; pkill -f 'ucf --three-way'; timeout 120 bash -c 'while pgrep -x "apt|dpkg" >/dev/null; do sleep 2; done' && DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a UCF_FORCE_CONFFOLD=1 dpkg --force-confdef --force-confold --configure -a && sshd -t && echo ALL CLEAR
```

## Put a project online

1. **Settings → GitHub:** connect a token (optional). DeckPanel then adds deploy keys and webhooks by itself.
2. **Databases:** install PostgreSQL or MySQL if needed, and create a database.
3. **Projects → Add a project:** choose the repository and branch.
4. **Choose what to run:** DeckPanel looks through the folders and works out how to build and start each one. Tick the ones you want, or choose **Set it up myself**.
5. **Environment:** paste your `.env`. "Insert database login" adds the database settings.
6. **Deploy now.**
7. **Domain:** add an A record for the domain that points to the server, then enter the domain and press **Apply**. A service can have several domains.

Your app must listen on the `PORT` environment variable, for example `app.listen(process.env.PORT)`. A bot or background worker has no web address: tick that in its setup.

New code on the branch goes live by itself. DeckPanel looks at GitHub every 30 seconds. With a token connected it also adds a webhook, and a deploy then starts within seconds of a push.

Ubuntu's own PostgreSQL can be too old for newer apps. If so, **Databases** offers an upgrade that keeps your data.

If a deploy fails, the reason is shown under **Deploys**, and **Log** has every detail.

## Python

DeckPanel recognises a folder with `requirements.txt`, `pyproject.toml`, `Pipfile` or `manage.py`. It installs the libraries in a private `.venv` and suggests a start command:

| Project | Start command |
|---|---|
| Django | `gunicorn YOUR_SITE.wsgi --bind 127.0.0.1:$PORT --workers 2` |
| Flask | `gunicorn app:app --bind 127.0.0.1:$PORT --workers 2` |
| FastAPI | `uvicorn main:app --host 127.0.0.1 --port $PORT` |
| Bot or script | `python bot.py` |

- `gunicorn` and `uvicorn` are added if your list of libraries does not have them.
- Django also runs `migrate` on each deploy, and `collectstatic` if `STATIC_ROOT` is set. Put your domain in `ALLOWED_HOSTS`. Django does not serve its static files itself in production; the `whitenoise` library does that.
- Projects use the server's own Python (3.10 on Ubuntu 22.04, 3.12 on 24.04) until you choose another, see below.
- The first Python deploy takes longer, because it installs the Python tools on the server. **Settings → Python → Set up Python now** does that ahead of time.

## Node.js and Python versions

**Settings** shows the version your projects use. **Add a version** downloads another one (Node.js from nodejs.org, Python through `uv`), and **Use this** makes it the normal one for all projects. A single service can have its own version under **Setup → More settings**.

A service switches when it is deployed, and its libraries are installed again. If a build fails, it keeps the version it had. The server's own Node.js and Python are never changed, because Ubuntu and the panel need them.

## Terminal

Press **Terminal** at the top, or Ctrl + `, for a root shell on the server. It keeps running when you change pages or reload, and closes after 30 minutes with nobody looking. **Terminal here** on a service opens one in its folder, as the project's own limited account.

## Backups

Each database has its own schedule under **Backups**: how often, at what time and how many to keep. You can download, restore or delete backups there, one or many at once, and upload a backup file from your computer. PostgreSQL backups end in `.dump`, its own compressed format. They hold the database only, not files your app saves on the server.

## Move an app you set up by hand

Keep the old one running until the new one works.

1. Add the project and its services in DeckPanel, and paste the contents of the old `.env`. Keep the same database settings and encryption keys.
2. Deploy. The app gets its own port, so it does not clash with the old one. For a moment two copies use the same database; if your app runs timed jobs, stop the old copy first.
3. Copy files your users uploaded, if the app stores them in its folder. The new folder is `/srv/deckhand/apps/PROJECT/repo`. Afterwards run `chown -R dh-PROJECT:dh-PROJECT` on what you copied.
4. Remove the old site from `/etc/nginx/sites-enabled/` and run `systemctl reload nginx`. Then set the domain in DeckPanel.
5. Stop the old app with `pm2 delete NAME && pm2 save`, and delete the old webhook on GitHub.

## Commands on the server

The panel was called Deckhand before. The `deckhand` command still works, and folders, services and the repository keep that name, so installed servers can update.

| Command | What it does |
|---|---|
| `deckpanel url` | Shows the panel's address |
| `deckpanel reset-password` | Makes a new password |
| `deckpanel status` / `logs` / `restart` | Checks or restarts the panel. Projects keep running |
| `deckpanel update` | Installs the newest version from GitHub |
| `deckpanel upgrade-postgres` | Moves your databases from an older PostgreSQL to version 18. Saves a copy first |
| `deckpanel uninstall` | Removes the panel. Projects and databases keep running |

To use another port: `DECKHAND_PORT=9443 bash /opt/deckhand/install.sh`

## Update the panel

After you push new panel code to GitHub, open **Settings → Panel version** and press **Check for updates**. The panel also looks by itself and shows a badge when there is something new. It lists what is new, and **Update the panel** installs it. If the new version does not start, the previous one is put back. Projects and databases keep running. `deckpanel update` does the same from the server.

Do not edit files in `/opt/deckhand` on the server: change them on your computer and push.

## Where things are

| Path | Contents |
|---|---|
| `/srv/deckhand/apps/` | Code and files of each project |
| `/srv/deckhand/runtimes/` | Node.js and Python versions you added |
| `/var/lib/deckhand/` | Panel settings, **including passwords and environment variables** |
| `/var/backups/deckhand/` | Database backups |
| `/etc/nginx/sites-available/deckhand-*` | Nginx sites |

Copy `/var/lib/deckhand` and `/var/backups/deckhand` to another computer now and then. Without the first, you lose encryption keys kept in your environment variables.

## Security

- The panel controls the whole server, so its password is as important as your root password. Wrong guesses are limited.
- Each project runs under its own limited Linux account, never as root, and cannot read other projects' files.
- Databases only accept connections from the server itself.
- Pushes are checked with a secret for each project. Deploy keys are read-only.
- This repository contains no secrets, so it can be public.

## Development

`npm run demo` opens the panel on your own computer with a pretend server behind it. `npm test` runs the quick tests. `test/e2e.sh` installs and uses DeckPanel for real; run it only on a throwaway Ubuntu machine. There are no npm dependencies to install; `public/vendor` holds copies of xterm.js and the Outfit and Geist Mono fonts with their licenses. `DESIGN.md` describes the look; follow it when you add a page.
