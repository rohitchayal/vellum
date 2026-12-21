#!/usr/bin/env bash
# Deploy Vellum to the Contabo VPS in one command. No secrets live in this file.
#
#   scripts/deploy-contabo.sh            build, upload, back up the data, install units, switch, restart, health-check
#   scripts/deploy-contabo.sh --setup    first time only: user, Node, systemd unit, Caddy site, env file; then deploy
#   scripts/deploy-contabo.sh --delete-book <id>  tombstone one book (syncs the removal to devices) after a backup; live counts before/after
#   scripts/deploy-contabo.sh --purge-book <id>   hard-delete one TEST book (smoke-test leftovers) after a backup; counts before/after
#   scripts/deploy-contabo.sh --env      rewrite the server env file (key + password) and restart (keeps the VELLUM_MAIL_* lines)
#   scripts/deploy-contabo.sh --mail     set up Email to Vellum from VELLUM_MAIL_ADDRESS, VELLUM_MAIL_ALLOW and
#                                        VELLUM_AGENTMAIL_WEBHOOK_SECRET (optional: VELLUM_AGENTMAIL_API_KEY, VELLUM_MAIL_SECRET)
#                                        in the environment; replaces only the mail lines in the env file, then restarts
#
# Reads the Gemini key from VELLUM_GEMINI_API_KEY in the environment and the gate password from
# $PASSWORD_FILE (created with a random password on first use). Both go to the server over ssh stdin
# into /etc/vellum/vellum.env (root, 0600), never on a command line.
set -euo pipefail
cd "$(dirname "$0")/.."
# Personal deploy settings (host, key, domain) can live outside the repo, e.g. ../deploy/contabo.env (never committed).
DEPLOY_ENV="${VELLUM_DEPLOY_ENV:-$(dirname "$0")/../../deploy/contabo.env}"
if [ -f "$DEPLOY_ENV" ]; then set -a; . "$DEPLOY_ENV"; set +a; fi

HOST="${VELLUM_DEPLOY_HOST:-${VELLUM_SSH_HOST:-}}"
if [ -z "$HOST" ]; then echo "Set VELLUM_SSH_HOST (or VELLUM_DEPLOY_HOST) to your server host or IP, e.g. in ../deploy/contabo.env" >&2; exit 2; fi
SSH_KEY="${VELLUM_DEPLOY_KEY:-$HOME/.ssh/id_ed25519}"
DOMAIN="${VELLUM_DEPLOY_DOMAIN:-${VELLUM_LIVE_URL:-}}"
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%%/*}"
if [ -z "$DOMAIN" ]; then echo "Set VELLUM_DEPLOY_DOMAIN (or VELLUM_LIVE_URL) to the site domain" >&2; exit 2; fi
PORT_REMOTE="${VELLUM_DEPLOY_PORT:-4741}"
DAILY_CAP="${VELLUM_DAILY_CAP:-400}"
PASSWORD_FILE="${VELLUM_PASSWORD_FILE:-$(dirname "$0")/../../deploy/vellum-password.txt}"
NODE_VERSION="${VELLUM_NODE_VERSION:-v22.23.5}"
SSH=(ssh -i "$SSH_KEY" -o BatchMode=yes -o ConnectTimeout=15 "root@$HOST")

mode="${1:-deploy}"

# The mail settings already on the server, so --env never drops them.
kept_mail_env() { "${SSH[@]}" 'grep -E "^VELLUM_(MAIL|AGENTMAIL)_" /etc/vellum/vellum.env 2>/dev/null || true'; }

push_mail_env() {
  : "${VELLUM_MAIL_ADDRESS:?VELLUM_MAIL_ADDRESS is not set}"
  : "${VELLUM_MAIL_ALLOW:?VELLUM_MAIL_ALLOW is not set}"
  if [ -z "${VELLUM_AGENTMAIL_WEBHOOK_SECRET:-}" ] && [ -z "${VELLUM_MAIL_SECRET:-}" ]; then echo "set VELLUM_AGENTMAIL_WEBHOOK_SECRET (AgentMail) or VELLUM_MAIL_SECRET (a relay)" >&2; exit 2; fi
  {
    for name in VELLUM_MAIL_ADDRESS VELLUM_MAIL_ALLOW VELLUM_MAIL_SECRET VELLUM_AGENTMAIL_WEBHOOK_SECRET VELLUM_AGENTMAIL_API_KEY; do
      [ -n "${!name:-}" ] && printf '%s=%s\n' "$name" "${!name}"
    done
  } | "${SSH[@]}" 'umask 077; set -e; test -f /etc/vellum/vellum.env; { grep -vE "^VELLUM_(MAIL|AGENTMAIL)_" /etc/vellum/vellum.env; cat; } > /etc/vellum/vellum.env.new; chmod 600 /etc/vellum/vellum.env.new; mv /etc/vellum/vellum.env.new /etc/vellum/vellum.env; chown root:root /etc/vellum/vellum.env'
  echo "mail settings written (values not shown)"
}

push_env() {
  local mail_lines; mail_lines="$(kept_mail_env)"
  if [ ! -s "$PASSWORD_FILE" ]; then
    mkdir -p "$(dirname "$PASSWORD_FILE")"
    (umask 077; head -c 24 /dev/urandom | base64 | tr -d '/+=\n' | head -c 24 > "$PASSWORD_FILE")
  fi
  chmod 600 "$PASSWORD_FILE"
  : "${VELLUM_GEMINI_API_KEY:?VELLUM_GEMINI_API_KEY is not set in the environment}"
  {
    printf 'NODE_ENV=production\nHOST=127.0.0.1\nPORT=%s\n' "$PORT_REMOTE"
    printf 'VELLUM_RATE_LIMIT=30\nVELLUM_DAILY_CAP=%s\n' "$DAILY_CAP"
    printf 'VELLUM_GEMINI_API_KEY=%s\n' "$VELLUM_GEMINI_API_KEY"
    printf 'VELLUM_PASSWORD=%s\n' "$(cat "$PASSWORD_FILE")"
    [ -n "$mail_lines" ] && printf '%s\n' "$mail_lines"
  } | "${SSH[@]}" 'umask 077; mkdir -p /etc/vellum && cat > /etc/vellum/vellum.env.new && chmod 600 /etc/vellum/vellum.env.new && mv /etc/vellum/vellum.env.new /etc/vellum/vellum.env'
  # the password also lives on the server, root-only, for reference
  "${SSH[@]}" 'umask 077; grep ^VELLUM_PASSWORD= /etc/vellum/vellum.env | cut -d= -f2- > /etc/vellum/password.txt'
  echo "env file written (key and password not shown)"
}

# The service, the nightly backup and its timer. Idempotent: run on every deploy so unit changes ship with the code.
install_units() {
  "${SSH[@]}" bash -s <<'REMOTE'
set -euo pipefail
NODE="/opt/vellum/node/bin/node --disable-warning=ExperimentalWarning"
cat > /etc/systemd/system/vellum.service <<UNIT
[Unit]
Description=Vellum reader and AI companion
After=network-online.target
Wants=network-online.target

[Service]
User=vellum
Group=vellum
WorkingDirectory=/opt/vellum/current
EnvironmentFile=/etc/vellum/vellum.env
# The durable store (SQLite + book files) lives in /var/lib/vellum, owned by vellum, outside any release.
Environment=VELLUM_DATA_DIR=/var/lib/vellum
StateDirectory=vellum
StateDirectoryMode=0750
ExecStart=$NODE dist-server/index.js
Restart=on-failure
RestartSec=3
TimeoutStopSec=20
MemoryMax=1G
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true

[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/vellum-backup.service <<UNIT
[Unit]
Description=Vellum backup (SQLite snapshot + shared book blobs into /var/lib/vellum/backups)

[Service]
Type=oneshot
User=vellum
Group=vellum
WorkingDirectory=/opt/vellum/current
Environment=VELLUM_DATA_DIR=/var/lib/vellum
StateDirectory=vellum
StateDirectoryMode=0750
ExecStart=$NODE dist-server/admin.js backup
Nice=10
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
UNIT
cat > /etc/systemd/system/vellum-backup.timer <<UNIT
[Unit]
Description=Nightly Vellum backup

[Timer]
OnCalendar=*-*-* 03:30:00
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable vellum >/dev/null 2>&1
systemctl enable --now vellum-backup.timer >/dev/null 2>&1
echo "units installed; backup timer: $(systemctl is-enabled vellum-backup.timer), next: $(systemctl list-timers vellum-backup.timer --no-legend | awk '{print $1, $2}')"
REMOTE
}

setup() {
  "${SSH[@]}" bash -s -- "$NODE_VERSION" "$DOMAIN" "$PORT_REMOTE" <<'REMOTE'
set -euo pipefail
NODE_VERSION="$1"; DOMAIN="$2"; PORT="$3"
id vellum >/dev/null 2>&1 || useradd --system --home-dir /opt/vellum --shell /usr/sbin/nologin vellum
mkdir -p /opt/vellum/releases /etc/vellum
if [ ! -x /opt/vellum/node/bin/node ] || [ "$(/opt/vellum/node/bin/node -v)" != "$NODE_VERSION" ]; then
  tmp=$(mktemp -d); cd "$tmp"
  curl -fsSLO "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-x64.tar.xz"
  curl -fsSLO "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
  grep " node-$NODE_VERSION-linux-x64.tar.xz\$" SHASUMS256.txt | sha256sum -c -
  rm -rf /opt/vellum/node && mkdir /opt/vellum/node
  tar -xJf "node-$NODE_VERSION-linux-x64.tar.xz" --strip-components=1 -C /opt/vellum/node
  cd /; rm -rf "$tmp"
fi
# Caddy: add a separate site only; every existing site stays as it is.
if ! grep -q "BEGIN vellum" /etc/caddy/Caddyfile; then
  cp -a /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.pre-vellum.$(date +%Y%m%d%H%M%S)"
  cat >> /etc/caddy/Caddyfile <<CADDY

# BEGIN vellum
# Vellum reader, gated by its own login page. The API streams (SSE), so it is not compressed or buffered.
$DOMAIN {
	@static not path /api/*
	encode @static zstd gzip
	reverse_proxy 127.0.0.1:$PORT {
		flush_interval -1
	}
}
# END vellum
CADDY
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || { echo "Caddyfile invalid; restoring"; cp -a "$(ls -t /etc/caddy/Caddyfile.pre-vellum.* | head -1)" /etc/caddy/Caddyfile; exit 1; }
  systemctl reload caddy
fi
echo "server setup done"
REMOTE
}

deploy() {
  if [ "${SKIP_BUILD:-0}" != 1 ]; then pnpm build >/dev/null; fi
  rel="$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
  tar -czf - dist dist-server | "${SSH[@]}" "set -e; mkdir -p /opt/vellum/releases/$rel && tar -xzf - -C /opt/vellum/releases/$rel && chown -R vellum:vellum /opt/vellum/releases/$rel"
  # Before anything changes: if there is data, take a backup with the new release's tool (and refuse to go on if that fails).
  "${SSH[@]}" "set -e; if [ -f /var/lib/vellum/vellum.db ]; then runuser -u vellum -- env VELLUM_DATA_DIR=/var/lib/vellum /opt/vellum/node/bin/node --disable-warning=ExperimentalWarning /opt/vellum/releases/$rel/dist-server/admin.js backup; else echo 'no data yet, nothing to back up'; fi"
  install_units
  "${SSH[@]}" "set -e; ln -sfn /opt/vellum/releases/$rel /opt/vellum/current.new && mv -T /opt/vellum/current.new /opt/vellum/current && systemctl restart vellum && ls -1dt /opt/vellum/releases/* | tail -n +4 | xargs -r rm -rf"
  for i in 1 2 3 4 5 6 7 8; do
    code=$("${SSH[@]}" "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT_REMOTE/login" || true)
    [ "$code" = 200 ] && { echo "deployed $rel; https://$DOMAIN/ is up"; return 0; }
    sleep 1
  done
  echo "service did not come up; see: ssh root@$HOST journalctl -u vellum -n 50" >&2
  return 1
}

case "$mode" in
  --setup) setup; push_env; deploy ;;
  --mail) push_mail_env; "${SSH[@]}" 'systemctl restart vellum' ;;
  --env) push_env; "${SSH[@]}" 'systemctl restart vellum' ;;
  --delete-book)
    id="${2:?usage: $0 --delete-book <book id>}"
    [[ "$id" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "bad id" >&2; exit 2; }
    "${SSH[@]}" "set -e; cd /opt/vellum/current && runuser -u vellum -- env VELLUM_DATA_DIR=/var/lib/vellum /opt/vellum/node/bin/node --disable-warning=ExperimentalWarning dist-server/admin.js delete-book $id" ;;
  --purge-book)
    id="${2:?usage: $0 --purge-book <book id>}"
    [[ "$id" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "bad id" >&2; exit 2; }
    "${SSH[@]}" "set -e; cd /opt/vellum/current && runuser -u vellum -- env VELLUM_DATA_DIR=/var/lib/vellum /opt/vellum/node/bin/node --disable-warning=ExperimentalWarning dist-server/admin.js purge-book $id" ;;
  deploy|"") deploy ;;
  *) echo "usage: $0 [--setup|--env|--mail|--delete-book|--purge-book]" >&2; exit 2 ;;
esac
