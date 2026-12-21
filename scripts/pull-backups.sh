#!/usr/bin/env bash
# Copy the server's Vellum backups to this box and check each copy. Run by hand (or from a routine):
#
#   scripts/pull-backups.sh           pull what is new, verify it, keep the newest 30 here
#   scripts/pull-backups.sh --now     take a fresh backup on the server first, then pull
#   scripts/pull-backups.sh --live    also download a live JSON export of the store (needs the login password file)
#
# Copies land in ../backups next to the repo (override with VELLUM_BACKUP_LOCAL). Tarballs and the shared blobs/ dir are pulled. Nothing is deleted on the server.
set -euo pipefail
cd "$(dirname "$0")/.."
# Personal deploy settings (host, key, domain) can live outside the repo, e.g. ../deploy/contabo.env (never committed).
DEPLOY_ENV="${VELLUM_DEPLOY_ENV:-$(dirname "$0")/../../deploy/contabo.env}"
if [ -f "$DEPLOY_ENV" ]; then set -a; . "$DEPLOY_ENV"; set +a; fi

HOST="${VELLUM_DEPLOY_HOST:-${VELLUM_SSH_HOST:-}}"
if [ -z "$HOST" ]; then echo "Set VELLUM_SSH_HOST (or VELLUM_DEPLOY_HOST) to your server host or IP, e.g. in ../deploy/contabo.env" >&2; exit 2; fi
SSH_KEY="${VELLUM_DEPLOY_KEY:-$HOME/.ssh/id_ed25519}"
DEST="${VELLUM_BACKUP_LOCAL:-$(dirname "$0")/../../backups}"
REMOTE_DIR="/var/lib/vellum/backups"
KEEP="${VELLUM_BACKUP_KEEP_LOCAL:-30}"
OPTS=(-i "$SSH_KEY" -o BatchMode=yes -o ConnectTimeout=15)
mkdir -p "$DEST"; chmod 700 "$DEST"

if [ "${1:-}" = "--now" ]; then
  ssh "${OPTS[@]}" "root@$HOST" 'systemctl start vellum-backup.service && echo "server backup taken"'
fi

pulled=0
while read -r sum name; do
  [ -n "$name" ] || continue
  if [ -f "$DEST/$name" ] && [ "$(sha256sum "$DEST/$name" | cut -d' ' -f1)" = "$sum" ]; then continue; fi
  scp "${OPTS[@]}" -q "root@$HOST:$REMOTE_DIR/$name" "$DEST/$name.part"
  got="$(sha256sum "$DEST/$name.part" | cut -d' ' -f1)"
  if [ "$got" != "$sum" ]; then rm -f "$DEST/$name.part"; echo "checksum mismatch for $name" >&2; exit 1; fi
  mv "$DEST/$name.part" "$DEST/$name"
  pulled=$((pulled + 1))
done < <(ssh "${OPTS[@]}" "root@$HOST" "cd $REMOTE_DIR 2>/dev/null && sha256sum vellum-*.tar.gz 2>/dev/null || true")

# Shared content-addressed blobs (needed to verify or restore a tarball that no longer embeds books/).
if ssh "${OPTS[@]}" "root@$HOST" "test -d $REMOTE_DIR/blobs"; then
  mkdir -p "$DEST/blobs"
  rsync -a --delete -e "ssh -i $SSH_KEY -o BatchMode=yes -o ConnectTimeout=15" "root@$HOST:$REMOTE_DIR/blobs/" "$DEST/blobs/"
fi

newest="$(ls -1 "$DEST"/vellum-*.tar.gz 2>/dev/null | sort | tail -1 || true)"
[ -n "$newest" ] || { echo "no backups on the server yet" >&2; exit 1; }
# Unpack the newest copy into a scratch dir and check the database and every book file.
if [ -f dist-server/admin.js ]; then
  node --disable-warning=ExperimentalWarning dist-server/admin.js verify "$newest"
else
  echo "(dist-server/admin.js not built; run pnpm build to verify copies)" >&2
fi
# Keep the newest $KEEP copies here.
ls -1 "$DEST"/vellum-*.tar.gz | sort | head -n -"$KEEP" | xargs -r rm -f

if [ "${1:-}" = "--live" ] || [ "${2:-}" = "--live" ]; then
  PASSWORD_FILE="${VELLUM_PASSWORD_FILE:-$(dirname "$0")/../../deploy/vellum-password.txt}"
  DOMAIN="${VELLUM_DEPLOY_DOMAIN:-${VELLUM_LIVE_URL:-}}"
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%%/*}"
if [ -z "$DOMAIN" ]; then echo "Set VELLUM_DEPLOY_DOMAIN (or VELLUM_LIVE_URL) to the site domain" >&2; exit 2; fi
  jar="$(mktemp)"; trap 'rm -f "$jar"' EXIT
  curl -fsS -c "$jar" -o /dev/null --data-urlencode "password@$PASSWORD_FILE" "https://$DOMAIN/login"
  out="$DEST/live-export-$(date +%Y%m%d-%H%M%S).json"
  curl -fsS -b "$jar" -o "$out" "https://$DOMAIN/api/export"
  chmod 600 "$out"
  echo "live export: $out"
fi
echo "pulled $pulled new backup(s); newest: $(basename "$newest"); in $DEST: $(ls -1 "$DEST"/vellum-*.tar.gz | wc -l)"
