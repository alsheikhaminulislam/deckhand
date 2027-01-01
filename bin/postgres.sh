#!/usr/bin/env bash
# Installs a current PostgreSQL, or moves the databases of an older one into it.
# Ubuntu's own version is often years old; this uses the packages of the PostgreSQL project.
set -euo pipefail
NEW=18
SOURCE=/etc/apt/sources.list.d/deckhand-postgresql.list
KEY=/etc/apt/keyrings/postgresql.asc
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 UCF_FORCE_CONFFOLD=1
die() { echo "$*" >&2; exit 1; }
apt_() { apt-get -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@"; }

add_source() {
  local name; name=$(. /etc/os-release; echo "${VERSION_CODENAME:-}")
  install -d -m 755 /etc/apt/keyrings
  curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o "$KEY"
  echo "deb [signed-by=$KEY] https://apt.postgresql.org/pub/repos/apt $name-pgdg main" > "$SOURCE"
  apt_ update || { rm -f "$SOURCE"; die "The PostgreSQL project's packages could not be reached, or they do not support this system."; }
}

case "${1:-}" in
  install)
    add_source
    apt_ install -y "postgresql-$NEW" ;;
  upgrade)
    # Only the server that is in use now, on the normal port, is moved. So running this twice is harmless.
    OLD=$(pg_lsclusters -h | awk '$2 == "main" && $3 == 5432 && $4 ~ /^online/ {print $1}')
    [ -n "$OLD" ] || die "No running PostgreSQL was found on port 5432."
    if [ "$OLD" -ge "$NEW" ]; then echo "PostgreSQL $OLD is already new enough."; exit 0; fi
    # The new version may already be installed beside the old one, empty and on another port. Only an empty one is replaced.
    if pg_lsclusters -h | awk '{print $1}' | grep -qx "$NEW"; then
      PORT=$(pg_lsclusters -h | awk -v n="$NEW" '$1 == n && $2 == "main" && $4 ~ /^online/ {print $3}')
      USED=unknown
      if [ -n "$PORT" ]; then
        USED=$(cd /; runuser -u postgres -- "/usr/lib/postgresql/$NEW/bin/psql" -X -p "$PORT" -d postgres -Atc "SELECT (SELECT count(*) FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres') + (SELECT count(*) FROM pg_roles WHERE rolname <> 'postgres' AND rolname !~ '^pg_') + (SELECT count(*) FROM pg_stat_user_tables)") || USED=unknown
      fi
      [ "$USED" = 0 ] || die "PostgreSQL $NEW already has its own databases here, or is not running, so nothing was changed. See: pg_lsclusters"
    fi
    install -d -m 700 /var/backups/deckhand
    SAVE=/var/backups/deckhand/before-postgres-$NEW-$(date +%Y%m%d-%H%M%S).sql
    echo "Saving all databases to $SAVE"
    (umask 077; cd /; runuser -u postgres -- pg_dumpall > "$SAVE")
    add_source
    apt_ install -y "postgresql-$NEW"
    # The package makes an empty server of its own, which is in the way. None with data existed before (checked above).
    if pg_lsclusters -h | awk '{print $1}' | grep -qx "$NEW"; then pg_dropcluster --stop "$NEW" main; fi
    echo "Moving the databases from PostgreSQL $OLD to $NEW. Apps cannot use them for a moment."
    (cd /; pg_upgradecluster -v "$NEW" "$OLD" main)
    pg_lsclusters -h | awk -v n="$NEW" '$1 == n && $3 == 5432 && $4 ~ /^online/ {ok=1} END {exit !ok}' || die "PostgreSQL $NEW is not running on port 5432. Your data is still in PostgreSQL $OLD and in $SAVE."
    echo
    echo "Done. Your databases now run on PostgreSQL $NEW, with the same names and passwords."
    echo "The old copy is stopped but kept. When your apps work, remove it with:  pg_dropcluster $OLD main" ;;
  *) die "Use: postgres.sh install|upgrade" ;;
esac
