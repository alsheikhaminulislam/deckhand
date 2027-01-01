#!/usr/bin/env bash
# Installs DeckPanel on a throwaway Ubuntu machine and uses it for real.
# Do NOT run this on a server you care about.
set -eEuo pipefail
[ "${DECKHAND_E2E:-}" = yes ] || { echo "Only for throwaway machines. Set DECKHAND_E2E=yes to continue."; exit 1; }
cd "$(dirname "$0")/.."
B=https://127.0.0.1:8787; JAR=$(mktemp)
NOW=start; LOG=$(mktemp); exec > >(tee "$LOG") 2>&1
step() { NOW="$*"; printf '\n=== %s\n' "$*"; }
# On failure, repeat the reason as a GitHub annotation, which can be read without opening the log.
report() {
  local code=$1 line=$2; [ "$code" = 0 ] && return
  sleep 1
  printf '::error title=%s (line %s)::%s\n' "$NOW" "$line" "$(grep -v '^Password' "$LOG" | tail -n 40 | tail -c 3500 | sed 's/%/%25/g' | awk '{printf "%s%%0A", $0}')"
}
LINE=0; trap 'LINE=$LINENO' ERR; trap 'report $? $LINE' EXIT
bad()  { echo "FAILED: $*" >&2; journalctl -u deckhand -n 60 --no-pager || true; exit 1; }
has()  { case "$1" in *"$2"*) echo "ok: $3" ;; *) printf 'got: %s\n' "$1"; bad "$3" ;; esac; }
api()  { # METHOD PATH [JSON]
  local out code
  out=$(curl -sk -b "$JAR" -c "$JAR" -X "$1" -H 'x-deckhand: 1' -H 'content-type: application/json' ${3:+--data "$3"} -w '\n%{http_code}' "$B/api$2")
  code=${out##*$'\n'}; out=${out%$'\n'*}
  [ "$code" = 200 ] || { echo "$1 $2 -> $code $out" >&2; return 1; }
  printf '%s' "$out"
}
job() { # wait for a job; $1 = job JSON, $2 = expected status
  local id s; id=$(jq -r .id <<<"$1")
  for _ in $(seq 1 600); do s=$(api GET "/jobs/$id"); [ "$(jq -r .status <<<"$s")" = running ] || break; sleep 1; done
  if [ "$(jq -r .status <<<"$s")" != "${2:-success}" ]; then curl -skN -m 3 -b "$JAR" "$B/api/jobs/$id/stream" || true; bad "job ended as: $s"; fi
  echo "ok: $(jq -r .title <<<"$s") -> $(jq -r .status <<<"$s")"
}

step "Install"
OUT=$(bash install.sh); echo "$OUT" | grep -v Password
PASS=$(sed -n 's/^Password:  //p' <<<"$OUT"); [ -n "$PASS" ] || bad "no password printed"
echo 'DECKHAND_ALLOW_LOCAL_GIT=1' >> /etc/deckhand/panel.env
bash install.sh | grep "has not changed" || bad "second install changed the password"
grep -q ALLOW_LOCAL_GIT /etc/deckhand/panel.env || bad "second install lost settings"
api POST /login "{\"password\":\"$PASS\"}" >/dev/null
api GET /server | jq -c '{firewall, services}'

step "A sample repository"
git config --system --add safe.directory '*'
W=$(mktemp -d); mkdir -p /srv/e2e "$W/backend" "$W/frontend"
git init -q --bare -b main /srv/e2e/app.git
cat > "$W/backend/server.js" <<'JS'
require('http').createServer((q, r) => r.end(`v1 ${process.env.GREETING} ${process.getuid() ? 'limited' : 'root'}`)).listen(process.env.PORT);
JS
cat > "$W/backend/package.json" <<'JSON'
{"name":"backend","version":"1.0.0","scripts":{"start":"node server.js","migrate":"node -e \"require('fs').writeFileSync('migrated','1')\""}}
JSON
echo '<h1>front v1</h1>' > "$W/frontend/index.html"
g() { git -C "$W" -c user.name=t -c user.email=t@example.com "$@"; }
g init -q -b main; (cd "$W/backend" && npm install --package-lock-only --silent); g add -A; g commit -qm "first"; g push -q /srv/e2e/app.git main; chmod -R a+rX /srv/e2e
FIRST=$(g rev-parse HEAD)

step "Create, scan, configure, deploy"
api POST /projects '{"name":"Shop","repo":"file:///srv/e2e/app.git","branch":"main"}' >/dev/null
SCAN=$(api POST /projects/shop/scan); has "$SCAN" '"dir":"backend"' "backend found"; has "$SCAN" '"dir":"frontend"' "frontend found"
for i in 0 1; do api POST /projects/shop/services "$(jq -c ".found[$i]" <<<"$SCAN")" >/dev/null; done
api PUT /projects/shop/services/backend/env "$(jq -nc '{env:"GREETING='"'"'a \"b\" $HOME `id` \\\\ c'"'"'\nPORT=1\n"}')" >/dev/null
job "$(api POST /projects/shop/deploy)"
PORT=$(api GET /projects/shop | jq '.services[0].port')
has "$(curl -s "127.0.0.1:$PORT")" 'v1 a "b" $HOME `id` \\ c limited' "app runs without root, with its exact environment"
[ -f /srv/deckhand/apps/shop/repo/backend/migrated ] || bad "the before-start command did not run"
[ "$(stat -c '%a %U' /srv/deckhand/apps/shop/repo/backend/.env)" = "600 dh-shop" ] || bad ".env permissions"

step "Domains through Nginx, with a pretend certificate authority"
cat > /usr/local/sbin/certbot <<'SH'
#!/bin/bash
while [ $# -gt 0 ]; do [ "$1" = --cert-name ] && N=$2; shift; done
D=/etc/letsencrypt/live/$N; mkdir -p "$D"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$N" -keyout "$D/privkey.pem" -out "$D/fullchain.pem" 2>/dev/null
SH
chmod +x /usr/local/sbin/certbot
job "$(api PUT /projects/shop/services/backend/domains '{"domains":"api.shop.test","https":true}')"
job "$(api PUT /projects/shop/services/frontend/domains '{"domains":"shop.test","https":false}')"
sleep 1
has "$(curl -sk --resolve api.shop.test:443:127.0.0.1 https://api.shop.test/)" 'v1' "API over HTTPS"
has "$(curl -sI -H 'Host: api.shop.test' http://127.0.0.1/)" 'https://api.shop.test/' "HTTP goes to HTTPS"
has "$(curl -s -H 'Host: shop.test' http://127.0.0.1/some/page)" 'front v1' "website with single-page addresses"
has "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: shop.test' http://127.0.0.1/.env)" 403 "hidden files are blocked"

step "Python"
mkdir -p "$W/py"; echo 'flask' > "$W/py/requirements.txt"
printf 'import os\nfrom flask import Flask\napp = Flask(__name__)\n@app.get("/")\ndef home():\n    return "py " + os.environ["GREETING"]\n' > "$W/py/app.py"
g add -A; g commit -qm "python"; g push -q /srv/e2e/app.git main; chmod -R a+rX /srv/e2e
SCAN=$(api POST /projects/shop/scan); has "$SCAN" 'gunicorn app:app' "Flask recognised"
api POST /projects/shop/services "$(jq -c '.found[] | select(.dir=="py")' <<<"$SCAN")" >/dev/null
api PUT /projects/shop/services/py/env '{"env":"GREETING=hello"}' >/dev/null
job "$(api POST /projects/shop/deploy)"
has "$(curl -s "127.0.0.1:$(api GET /projects/shop | jq '.services[] | select(.id=="py") | .port')")" 'py hello' "Flask answers through gunicorn"

step "Push to deploy"
SECRET=$(api GET /projects/shop/hook | jq -r .secret)
push() {
  local body='{"ref":"refs/heads/main"}' sig
  sig=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/.* //')
  curl -sk --resolve api.shop.test:443:127.0.0.1 -H 'x-github-event: push' -H "x-hub-signature-256: sha256=${1:-$sig}" -d "$body" https://api.shop.test/_deckhand/hook/shop
}
idle() { for _ in $(seq 1 120); do [ "$(api GET /projects/shop | jq .busy)" = false ] && return; sleep 1; done; bad "deploy did not end"; }
sed -i 's/v1/v2/' "$W/backend/server.js"; g commit -qam "second"; g push -q /srv/e2e/app.git main; chmod -R a+rX /srv/e2e
has "$(push 00)" 'Invalid signature' "forged push refused"
has "$(push)" 'Deploy started' "signed push accepted"; idle
has "$(curl -s "127.0.0.1:$PORT")" 'v2' "new version is live"

step "A broken deploy keeps the old version running"
echo '{"name":"backend","version":"1.0.0","dependencies":{"deckhand-no-such-package-xyz":"1.0.0"},"scripts":{"start":"node server.js"}}' > "$W/backend/package.json"
g commit -qam "broken"; g push -q /srv/e2e/app.git main; chmod -R a+rX /srv/e2e; push >/dev/null; idle
[ "$(api GET /projects/shop | jq -r '.deployments[0].status')" = failed ] || bad "a broken deploy should fail"
has "$(curl -s "127.0.0.1:$PORT")" 'v2' "old version still running"

step "Going back to an earlier version"
job "$(api POST /projects/shop/deploy "{\"sha\":\"$FIRST\"}")"; has "$(curl -s "127.0.0.1:$PORT")" 'v1' "first version is back"

step "Crashes and reboots"
systemctl kill -s KILL deckhand-app-shop.backend; sleep 6; has "$(curl -s "127.0.0.1:$PORT")" 'v1' "restarted after a crash"
[ "$(systemctl is-enabled deckhand-app-shop.backend)" = enabled ] || bad "not set to start at boot"
[ "$(systemctl is-enabled deckhand)" = enabled ] || bad "panel not set to start at boot"
has "$(timeout 3 curl -skN -b "$JAR" "$B/api/projects/shop/services/backend/logs" || true)" 'event: log' "live logs"

step "Terminal"
cat > /tmp/e2e-term.mjs <<'JS'
const [base, cookie] = process.argv.slice(2);
const ws = new WebSocket(`${base.replace('http', 'ws')}/api/terminal?cols=90&rows=20&project=shop&service=backend`, { headers: { cookie, origin: base } });
const type = (d, ms) => setTimeout(() => ws.send(JSON.stringify({ t: 'in', d })), ms);
ws.onmessage = (e) => process.stdout.write(JSON.parse(e.data).d ?? '');
ws.onopen = () => { type('read -p name: n && echo hello-$n-$(id -un)\r', 2000); type('Ada\r', 3000); type('exit\r', 4000); };
setTimeout(() => process.exit(), 6000);
JS
has "$(NODE_TLS_REJECT_UNAUTHORIZED=0 node /tmp/e2e-term.mjs "$B" "deckhand=$(awk '$6=="deckhand"{print $7}' "$JAR")" 2>/dev/null)" 'hello-Ada-dh-shop' "typed in the project's terminal"

databases() { # engine
  step "Databases: $1"
  local d=/databases/$1/shop_db q
  q() { api POST "$d/query" "$(jq -nc --arg s "$1" '{sql:$s}')"; }
  if [ "$(api GET /databases | jq ".engines[] | select(.engine==\"$1\") | .running")" != true ]; then job "$(api POST "/engines/$1/install")"; fi
  api POST "/databases/$1" '{"name":"shop_db"}' >/dev/null
  api POST "$d/tables" "{\"name\":\"items\",\"columns\":[{\"name\":\"id\",\"type\":\"$2\",\"primary\":true},{\"name\":\"label\",\"type\":\"text\",\"required\":true}]}" >/dev/null
  q "INSERT INTO items (label) VALUES ('a, \"b\"'), ('c')" >/dev/null
  has "$(api POST "$d/rows" '{"schema":"'"$3"'","table":"items","page":0}' | jq -c .rows)" '["1","a, \"b\""]' "rows read back"
  local t='"schema":"'"$3"'","table":"items"'
  api POST "$d/column-add" "{$t,\"name\":\"note\",\"type\":\"varchar(50)\",\"default\":\"'new'\"}" >/dev/null
  api POST "$d/column-change" "{$t,\"column\":\"note\",\"name\":\"remark\",\"type\":\"varchar(80)\",\"default\":\"'old'\",\"required\":true}" >/dev/null
  api POST "$d/row-add" "{$t,\"values\":{\"label\":\"it's \\\\ ok\"}}" >/dev/null
  api POST "$d/row-change" "{$t,\"rowId\":{\"id\":\"2\"},\"values\":{\"label\":\"changed\"}}" >/dev/null
  has "$(api POST "$d/rows" "{$t,\"page\":0}" | jq -c .rows)" '["2","changed","new"],["3","it'"'"'s \\ ok","old"]' "rows and columns changed"
  api POST "$d/row-delete" "{$t,\"rowId\":{\"id\":\"3\"}}" >/dev/null
  URL=$(api GET "$d" | jq -r .credentials.url)
  job "$(api POST "$d/backup")"
  q "DELETE FROM items" >/dev/null
  job "$(api POST "$d/restore" "$(api GET "$d" | jq -c '{file:.backups[0].file}')")"
  has "$(q 'SELECT count(*) AS n FROM items')" '"2"' "backup restored"
}
databases postgres bigserial public
has "$(psql "$URL" -Atc "INSERT INTO items (label) VALUES ('app') RETURNING label")" app "the app's own login can use its tables"
databases mysql "bigint auto_increment" ""
has "$(mysql --no-defaults -h127.0.0.1 -ushop_db -p"$(api GET /databases/mysql/shop_db | jq -r .credentials.password)" shop_db -e 'SELECT label FROM items' 2>/dev/null)" c "MySQL login works"
for e in postgres mysql; do api DELETE "/databases/$e/shop_db" '{"confirm":"shop_db"}' >/dev/null; done

step "Firewall and clean-up"
api POST /server/firewall >/dev/null; has "$(ufw status)" "8787/tcp" "panel port allowed"; has "$(ufw status)" "22/tcp" "SSH allowed"
api DELETE /projects/shop '{"confirm":"Shop"}' >/dev/null
[ ! -e /srv/deckhand/apps/shop ] && ! id dh-shop >/dev/null 2>&1 || bad "project not fully removed"
nginx -t 2>/dev/null || bad "nginx configuration broken after removal"
step "Updating the panel from the browser"
rm -rf /opt/deckhand/.git; git init -q --bare -b main /srv/e2e/panel.git
P=(git -C /opt/deckhand -c user.name=t -c user.email=t@example.com)
"${P[@]}" init -q -b main; "${P[@]}" add -A; "${P[@]}" commit -qm "installed"
"${P[@]}" remote add origin /srv/e2e/panel.git; "${P[@]}" push -q -u origin main
N=$(mktemp -d); git clone -q /srv/e2e/panel.git "$N"
release() { git -C "$N" -c user.name=t -c user.email=t@example.com commit -qam "$1"; git -C "$N" push -q; }
finish() { # expected result
  for _ in $(seq 1 180); do
    sleep 1; systemctl is-active --quiet deckhand-update || { [ "$(cat /var/lib/deckhand/update-result)" != running ] && break; }
  done
  [ "$(cat /var/lib/deckhand/update-result)" = "$1" ] || { journalctl -u deckhand-update -n 60 --no-pager; bad "update should end as $1"; }
  api POST /login "{\"password\":\"$PASS\"}" >/dev/null
}
sed -i 's/"version": "[^"]*"/"version": "9.9.9"/' "$N/package.json"; release "newer panel"
has "$(api GET /update | jq -c .changes)" 'newer panel' "update is offered"
echo running > /var/lib/deckhand/update-result; api POST /update >/dev/null; finish ok
has "$(api GET /session)" '9.9.9' "new panel version is running"
echo 'this is not javascript' >> "$N/server.js"; release "broken panel"
echo running > /var/lib/deckhand/update-result; api POST /update >/dev/null; finish undone
has "$(api GET /session)" '9.9.9' "a broken update is undone"

printf '\nEverything passed.\n'
