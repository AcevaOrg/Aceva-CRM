#!/usr/bin/env bash
# Sets up updates without downtime on the live server. Run once as root; safe to run again (also after an error).
#   - systemd keeps the ports of the API and the website open while they restart
#   - every new version of main is built beside the running one and then switched to (aceva-deploy.sh)
# The one short interruption (some seconds) is the change to the new kind of port, done once with the code that is
# already running. It runs no database migration and touches no other website and no Nginx setting.
set -Eeuo pipefail

APP=/home/aceva/Aceva-CRM
RELEASES=/home/aceva/releases
STATE=/var/lib/aceva-deploy
LIB=/usr/local/lib/aceva-deploy
ENVF=/etc/aceva/api.env
SOURCE=https://github.com/AcevaOrg/Aceva-CRM.git
NODE=/opt/aceva-node24/bin/node
BUILD_USER=aceva
API_PORT=4000
WEB_PORT=3100
CONFIG="${ACEVA_DEPLOY_CONFIG:-/etc/aceva/deploy.conf}" # only the rehearsal writes one
# shellcheck disable=SC1090
[ ! -f "$CONFIG" ] || . "$CONFIG"
UNITS=/etc/systemd/system
STEP=start

step() { STEP="$1"; echo; echo "== $1 =="; }
as_build() { su - "$BUILD_USER" -c "$1"; }
healthy() {
  for _ in $(seq 1 20); do
    if curl -fsS -m 5 "http://127.0.0.1:$API_PORT/api/v1/health" 2>/dev/null | grep '"status":"ok"' >/dev/null &&
      [ "$(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$WEB_PORT/login" || true)" = 200 ]; then
      return 0
    fi
    sleep 2
  done
  return 1
}
trap 'echo; echo "== STOPPED at step: $STEP =="; echo "Send a screenshot of the lines above."' ERR

step "checks (nothing changes yet)"
[ "$(id -u)" = 0 ] || { echo "Run this as root."; false; }
for user in "$BUILD_USER" aceva-api aceva-web; do id "$user" >/dev/null; done
for program in git curl flock systemd-run tar; do command -v "$program" >/dev/null || { echo "$program is missing"; false; }; done
[ -x "$NODE" ] || { echo "Node 24 is missing in /opt/aceva-node24"; false; }
[ -f "$ENVF" ] || { echo "The settings file $ENVF was not found."; false; }
[ -f "$APP/frontend/.env.production" ] || { echo "$APP/frontend/.env.production was not found."; false; }
systemctl cat aceva-api.service aceva-web.service >/dev/null
healthy || { echo "The site does not answer on this server right now. Nothing was changed."; false; }
[ "$(df -Pk "$APP" | awk 'NR==2 {print $4}')" -gt 5242880 ] || { echo "Less than 5 GB of free disk space. Nothing was changed."; false; }
# The 2 AM day needs the date it starts on. It is set once.
if ! grep -q '^COMPANY_DAY_FROM=' "$ENVF" && [ "$((10#$(TZ=PKT-5 date +%H)))" -lt 2 ]; then
  echo "It is between midnight and 2 AM in Pakistan. Run this again after 2:00 AM. Nothing was changed."
  false
fi
echo ok

step "download from GitHub (nothing changes yet)"
SHA="$(as_build "timeout 60 git ls-remote '$SOURCE' refs/heads/main" | awk '{print $1}')"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "GitHub could not be reached. Nothing was changed."; false; }
as_build "GIT_TERMINAL_PROMPT=0 timeout 300 git -C '$APP' fetch -q '$SOURCE' main"
as_build "git -C '$APP' cat-file -e '$SHA:deploy/live/aceva-deploy.sh'" 2>/dev/null ||
  { echo "The main branch does not have the new files yet: merge the pull request first. Nothing was changed."; false; }
TMP="$(mktemp -d)"
chown "$BUILD_USER" "$TMP"
as_build "set -o pipefail && git -C '$APP' archive $SHA deploy/live | tar -x -C '$TMP'"
echo "main is at ${SHA:0:7}"

step "install the update program"
install -d -m 755 "$LIB" "$RELEASES"
install -d -m 700 "$STATE"
install -m 755 "$TMP/deploy/live/aceva-deploy.sh" /usr/local/sbin/aceva-deploy
install -m 644 "$TMP/deploy/live/listen-fd.cjs" "$TMP/deploy/live/check-migrations.mjs" "$LIB/"
rm -rf "$TMP"
bash -n /usr/local/sbin/aceva-deploy
# The first "current" version is the folder the site runs from today.
[ -L "$RELEASES/original" ] || ln -s "$APP" "$RELEASES/original"
[ -L "$RELEASES/current" ] || ln -s original "$RELEASES/current"
echo ok

step "keep the two ports open during restarts"
install -d "$UNITS/aceva-api.service.d" "$UNITS/aceva-web.service.d"
printf '[Unit]\nDescription=Aceva API port\n\n[Socket]\nListenStream=%s\nBindIPv6Only=both\n\n[Install]\nWantedBy=sockets.target\n' \
  "$API_PORT" >"$UNITS/aceva-api.socket"
printf '[Unit]\nDescription=Aceva website port\n\n[Socket]\nListenStream=127.0.0.1:%s\n\n[Install]\nWantedBy=sockets.target\n' \
  "$WEB_PORT" >"$UNITS/aceva-web.socket"
cat >"$UNITS/aceva-api.service.d/aceva-deploy.conf" <<EOF
[Unit]
Requires=aceva-api.socket
After=aceva-api.socket

[Service]
WorkingDirectory=$RELEASES/current/backend
Environment=ACEVA_LISTEN_PORT=$API_PORT ACEVA_CLOSE_ON_STOP=1
ExecStart=
ExecStart=$NODE --require=$LIB/listen-fd.cjs dist/main.js
EOF
cat >"$UNITS/aceva-web.service.d/aceva-deploy.conf" <<EOF
[Unit]
Requires=aceva-web.socket
After=aceva-web.socket

[Service]
WorkingDirectory=$RELEASES/current/frontend
Environment=ACEVA_LISTEN_PORT=$WEB_PORT
ExecStart=
ExecStart=$NODE --require=$LIB/listen-fd.cjs $RELEASES/current/frontend/node_modules/next/dist/bin/next start -H 127.0.0.1 -p $WEB_PORT
EOF

undo_ports() {
  echo "Putting the two services back as they were."
  rm -f "$UNITS/aceva-api.service.d/aceva-deploy.conf" "$UNITS/aceva-web.service.d/aceva-deploy.conf"
  systemctl disable -q aceva-api.socket aceva-web.socket 2>/dev/null || true
  systemctl stop aceva-web aceva-api aceva-api.socket aceva-web.socket 2>/dev/null || true
  rm -f "$UNITS/aceva-api.socket" "$UNITS/aceva-web.socket"
  systemctl daemon-reload
  systemctl reset-failed aceva-api aceva-web 2>/dev/null || true
  systemctl start aceva-api aceva-web
}

systemctl daemon-reload
SWITCHED=no
if systemctl is-active --quiet aceva-api.socket && systemctl is-active --quiet aceva-web.socket; then
  echo "already in place"
else
  SWITCHED=yes
  echo "Restarting once (the site is away for some seconds)."
  systemctl stop aceva-web aceva-api
  if ! { systemctl enable -q --now aceva-api.socket aceva-web.socket && /usr/local/sbin/aceva-deploy restart; }; then
    journalctl -u aceva-api -u aceva-web -n 30 --no-pager || true
    undo_ports
    if healthy; then echo "The site is running as before."; fi
    false
  fi
  echo ok
fi

step "the start date of the 2 AM day"
if grep -q '^COMPANY_DAY_FROM=' "$ENVF"; then
  echo "kept: $(grep '^COMPANY_DAY_FROM=' "$ENVF" | tail -n 1)"
else
  cp -p "$ENVF" /root/aceva-api.env.before-2am-day
  printf '\nCOMPANY_DAY_FROM=%s\n' "$(TZ=PKT-5 date +%F)" >>"$ENVF"
  echo "added"
fi

step "put the newest version live (the site keeps serving while it builds; several minutes)"
/usr/local/sbin/aceva-deploy || true

step "look for new versions every 3 minutes"
printf '[Unit]\nDescription=Put the newest version of Aceva live\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=oneshot\nExecStart=/usr/local/sbin/aceva-deploy\nNice=5\nTimeoutStartSec=3600\n' \
  >"$UNITS/aceva-deploy.service"
printf '[Unit]\nDescription=Look for a new version of Aceva\n\n[Timer]\nOnBootSec=3min\nOnUnitInactiveSec=3min\n\n[Install]\nWantedBy=timers.target\n' \
  >"$UNITS/aceva-deploy.timer"
systemctl daemon-reload
systemctl enable -q --now aceva-deploy.timer
echo ok

step "proof: restart each service while asking for it"
ask_during_restart() { # service address
  local out
  out="$(mktemp)"
  (for _ in $(seq 1 60); do
    curl -s -o /dev/null -m 60 -w '%{http_code}\n' "$2" || true
    sleep 0.2
  done) >"$out" &
  sleep 2
  systemctl restart "$1"
  wait $!
  echo "$1: $(grep -c . "$out") requests during a restart, $(grep -vc '^200$' "$out" || true) failed"
  rm -f "$out"
}
# Only the first time: a repeat run does not restart a site that works.
if [ "$SWITCHED" = yes ]; then
  ask_during_restart aceva-web "http://127.0.0.1:$WEB_PORT/login"
  ask_during_restart aceva-api "http://127.0.0.1:$API_PORT/api/v1/health"
else
  echo "skipped: the ports were already in place"
fi
healthy

step "result"
/usr/local/sbin/aceva-deploy status
echo
echo "== DONE. From now on a new version of main goes live by itself. To look: aceva-deploy status =="
