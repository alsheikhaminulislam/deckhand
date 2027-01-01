# Deckhand

A small control panel for your own VPS. Install it once, then add projects from the browser instead of typing the same setup commands for each one.

- **Projects from GitHub.** Public or private. One repository can hold several services, such as an API and a website.
- **Update on push.** Each push to your branch is downloaded, built and started. If a build fails, the old version keeps running. You can go back to an earlier version.
- **Always on.** Apps restart after a crash and start again after a reboot (systemd does the job PM2 does).
- **Environment variables** for each service, edited in the browser.
- **Domains and HTTPS.** Nginx sites and free Let's Encrypt certificates that renew themselves.
- **Databases.** PostgreSQL and MySQL: create databases and tables, look at rows, run SQL, back up every night, restore.
- **Logs and commands.** Live logs, and one-time commands that can ask you questions.

Works on Ubuntu 22.04 and 24.04. Debian 12 should work too but is not tested.

## Install

Connect to your server with SSH as root, then run:

```bash
apt update && apt install -y git
git clone https://github.com/alsheikhaminulislam/deckhand.git /opt/deckhand
bash /opt/deckhand/install.sh
```

The last lines show the panel's address and your password. Save the password.

Open the address. The browser warns about the certificate because the server made it itself: choose **Advanced**, then continue. To remove the warning, give the panel a domain under **Settings**. If the page does not open, allow port 8787 in your VPS provider's firewall.

It is safe on a server that is already in use. Existing Nginx sites, PM2 apps and databases are left alone.

## Put a project online

1. **Settings → GitHub:** connect a token (optional). Deckhand then adds keys and webhooks for you.
2. **Databases:** install PostgreSQL or MySQL if needed, and create a database.
3. **Projects → Add a project:** choose the repository and branch.
4. **Look for services:** Deckhand suggests what it finds in each folder. Press **Set up** on the ones you want.
5. **Environment:** paste your `.env`. "Insert database login" adds the database settings.
6. **Deploy now.**
7. **Domain:** add an A record for the domain that points to the server, then enter the domain and press **Apply**.

Your app must listen on the `PORT` environment variable, for example `app.listen(process.env.PORT)`.

## Move an app you set up by hand

Keep the old one running until the new one works.

1. Add the project and its services in Deckhand, and paste the contents of the old `.env`. Keep the same database settings and encryption keys.
2. Deploy. The app gets its own port, so it does not clash with the old one. For a moment two copies use the same database; if your app runs timed jobs, stop the old copy first.
3. Copy files your users uploaded, if the app stores them in its folder. The new folder is `/srv/deckhand/apps/PROJECT/repo`. Afterwards run `chown -R dh-PROJECT:dh-PROJECT` on what you copied.
4. Remove the old site from `/etc/nginx/sites-enabled/` and run `systemctl reload nginx`. Then set the domain in Deckhand.
5. Stop the old app with `pm2 delete NAME && pm2 save`, and delete the old webhook on GitHub.

## Commands on the server

| Command | What it does |
|---|---|
| `deckhand url` | Shows the panel's address |
| `deckhand reset-password` | Makes a new password |
| `deckhand status` / `logs` / `restart` | Checks or restarts the panel. Projects keep running |
| `deckhand update` | Installs the newest version from GitHub |
| `deckhand uninstall` | Removes the panel. Projects and databases keep running |

To use another port: `DECKHAND_PORT=9443 bash /opt/deckhand/install.sh`

## Update the panel

After you push new panel code to GitHub, open **Settings → Panel updates** and press **Check for updates**. It lists what is new and whether the tests passed, and **Update the panel** installs it. If the new version does not start, the previous one is put back. Projects and databases keep running. `deckhand update` does the same from the server.

Do not edit files in `/opt/deckhand` on the server: change them on your computer and push.

## Where things are

| Path | Contents |
|---|---|
| `/srv/deckhand/apps/` | Code and files of each project |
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

`npm run demo` opens the panel on your own computer with a pretend server behind it. `npm test` runs the quick tests. On GitHub, `test/e2e.sh` also installs Deckhand on real Ubuntu machines and uses it. There are no npm dependencies.
