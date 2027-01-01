#!/usr/bin/env bash
# Installs or updates DeckPanel. Safe to run again: it keeps your projects, settings and password.
# It does not change Nginx sites, PM2 apps or databases that are already on the server.
set -euo pipefail

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*"; }
die()  { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "Run this as root: sudo bash install.sh"
[ -d /run/systemd/system ] || die "DeckPanel needs a normal Ubuntu or Debian server with systemd."
. /etc/os-release
case "${ID:-} ${ID_LIKE:-}" in *ubuntu*|*debian*) ;; *) die "DeckPanel supports Ubuntu and Debian. This server runs ${PRETTY_NAME:-something else}." ;; esac

HOME_DIR=/opt/deckhand
CONF=/etc/deckhand/panel.env
SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
[ -f "$SRC/server.js" ] || die "Run install.sh from the downloaded deckhand folder."
if [ -f "$CONF" ]; then . "$CONF"; fi
PORT=${DECKHAND_PORT:-8787}
case "$PORT" in *[!0-9]*|'') die "DECKHAND_PORT must be a number." ;; esac

export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
say "Installing what DeckPanel needs"
apt-get -o DPkg::Lock::Timeout=300 update -q
apt-get -o DPkg::Lock::Timeout=300 install -y -q ca-certificates curl git openssl openssh-client nginx certbot ufw iproute2 procps util-linux

if ! systemctl is-active --quiet nginx; then
  systemctl enable --now nginx || warn "Nginx could not start. Another web server (such as Apache) is probably using port 80. Domains will not work until that is solved."
fi

# Node.js must be installed for the whole server: one inside /root or /home (nvm) cannot be used by projects.
NODE=""
for n in /usr/bin/node /usr/local/bin/node; do
  if [ -x "$n" ]; then case "$(readlink -f "$n")" in /root/*|/home/*) ;; *) NODE=$n; break ;; esac; fi
done
node_ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=12)?0:1)'; }
if [ -n "$NODE" ] && ! node_ok "$NODE"; then
  [ "${UPGRADE_NODE:-0}" = 1 ] || die "This server has Node.js $("$NODE" -v); DeckPanel needs 20.12 or newer.
Apps already running here may depend on the old version, so it was not changed.
To install Node.js 24 in its place, run:  UPGRADE_NODE=1 bash install.sh"
  NODE=""
fi
if [ -z "$NODE" ]; then
  say "Installing Node.js 24"
  install -d -m 755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource.gpg.key -o /etc/apt/keyrings/nodesource.asc
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.asc] https://deb.nodesource.com/node_24.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get -o DPkg::Lock::Timeout=300 update -q
  apt-get -o DPkg::Lock::Timeout=300 install -y -q nodejs
  NODE=/usr/bin/node
  node_ok "$NODE" || die "Node.js could not be installed in a new enough version."
fi

if ! systemctl is-active --quiet deckhand && ss -Hltn "sport = :$PORT" | grep -q .; then
  die "Port $PORT is already in use. Choose another:  DECKHAND_PORT=9443 bash install.sh"
fi

say "Setting up the panel"
if [ "$SRC" != "$HOME_DIR" ]; then mkdir -p "$HOME_DIR"; cp -a "$SRC/." "$HOME_DIR/"; fi
chown -R root:root "$HOME_DIR"; chmod -R go-w "$HOME_DIR"
install -m 755 "$HOME_DIR/bin/deckhand" /usr/local/bin/deckhand
ln -sfn /usr/local/bin/deckhand /usr/local/bin/deckpanel
install -d -m 755 /etc/deckhand /srv/deckhand /srv/deckhand/apps /srv/deckhand/runtimes /var/www/deckhand-acme
install -d -m 700 /var/lib/deckhand /var/lib/deckhand/tls /var/lib/deckhand/logs /var/backups/deckhand
# Keep any other settings that are already in the file.
touch "$CONF"; chmod 600 "$CONF"
sed -i '/^DECKHAND_PORT=/d;/^DECKHAND_NODE=/d' "$CONF"
printf 'DECKHAND_PORT=%s\nDECKHAND_NODE=%s\n' "$PORT" "$NODE" >> "$CONF"

TLS=/var/lib/deckhand/tls
if [ ! -f "$TLS/cert.pem" ]; then
  (umask 077; openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=deckhand" -addext "subjectAltName=DNS:deckhand" -keyout "$TLS/key.pem" -out "$TLS/cert.pem" 2>/dev/null)
fi

PASSWORD=""
[ -f /var/lib/deckhand/auth.json ] || PASSWORD=$("$NODE" "$HOME_DIR/bin/set-password.js")

cat > /etc/systemd/system/deckhand.service <<UNIT
[Unit]
Description=DeckPanel server panel
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$HOME_DIR
Environment=HOME=/root
EnvironmentFile=$CONF
ExecStart=$NODE $HOME_DIR/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q deckhand
systemctl restart deckhand

if ufw status 2>/dev/null | grep -q 'Status: active'; then ufw allow "$PORT/tcp" >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; fi

for _ in $(seq 1 20); do
  if curl -fsk -o /dev/null "https://127.0.0.1:$PORT/"; then UP=1; break; fi
  sleep 1
done
[ "${UP:-}" = 1 ] || { journalctl -u deckhand -n 30 --no-pager; die "The panel did not start. The lines above say why."; }

IP=$(hostname -I | awk '{print $1}')
say "DeckPanel is running"
echo "Open:      https://$IP:$PORT"
if [ -n "$PASSWORD" ]; then
  echo "Password:  $PASSWORD"
  echo
  echo "Save this password now; it is not shown again. (\"deckpanel reset-password\" makes a new one.)"
else
  echo "Your password has not changed."
fi
echo
echo "Your browser warns about the certificate the first time, because the server made it itself."
echo "Choose Advanced, then continue. Adding a domain under Settings removes the warning."
echo "If the page does not open, allow port $PORT in your VPS provider's firewall."
