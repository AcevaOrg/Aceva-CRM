#!/usr/bin/env bash
# Installs the Aceva TEST site on a server prepared with docs/DEPLOY-VPS-KVM2.md (sections 4 to 6 and 11).
# Run as root:   bash /home/aceva/Aceva-CRM/deploy/staging/install.sh <public IPv4 of the tester>
# It runs no database migration and changes no other website. It is safe to run again after an error.
set -Eeuo pipefail

TESTER_IP="${1:-}"
APP_DIR=/home/aceva/Aceva-CRM
KIT="$APP_DIR/deploy/staging"
NODE=/opt/aceva-node24/bin/node
SITE=flow.acevatech.com
STEP=start

stopped() {
  echo
  echo "== STOPPED at step: $STEP =="
  if [ "$STEP" = services ]; then journalctl -u aceva-api -u aceva-web -n 40 --no-pager || true; fi
  echo "Send a screenshot of the lines above."
}
trap stopped ERR
step() { STEP="$1"; echo; echo "== $1 =="; }
code() { curl -s -o /dev/null -m 30 -w '%{http_code}' "$1" || true; }

step checks
[ "$(id -u)" = 0 ] || { echo "Run this as root."; false; }
[[ "$TESTER_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || { echo "Give a public IPv4 address. Got: '$TESTER_IP'"; false; }
for user in aceva aceva-api aceva-web; do id "$user" >/dev/null; done
[ -x "$NODE" ] || { echo "Node 24 is missing in /opt/aceva-node24"; false; }
[ -s /root/aceva-redis-password ] || { echo "The Redis password file is missing"; false; }
[ -e /etc/nginx/sites-enabled/aceva ] || { echo "The Nginx site is missing"; false; }
systemctl is-active --quiet redis-server
printf 'zPING\0' | nc -w 10 127.0.0.1 3310 | grep -q PONG
SERVER_IP="$(getent ahostsv4 "$SITE" | awk 'NR==1{print $1}')"
[ -n "$SERVER_IP" ] || { echo "$SITE does not resolve on this server"; false; }
echo ok

step "database certificate"
install -m 644 -o root -g root "$KIT/supabase-ca.crt" /etc/aceva/supabase-ca.crt
echo ok

step "settings file"
if [ -s /etc/aceva/api.env ]; then
  echo "kept the existing /etc/aceva/api.env"
else
  echo "Two values from the PC are needed. Nothing shows while you paste."
  read -r -s -p "1) Paste DATABASE_URL, then press Enter: " INPUT_DB </dev/tty; echo
  read -r -s -p "2) Paste DATA_ENCRYPTION_KEY, then press Enter: " INPUT_KEY </dev/tty; echo
  INPUT_DB="$INPUT_DB" INPUT_KEY="$INPUT_KEY" REDIS_PASSWORD="$(cat /root/aceva-redis-password)" SITE="$SITE" \
    "$NODE" "$KIT/write-env.mjs" /etc/aceva/api.env
  unset INPUT_DB INPUT_KEY
fi

step "folder for uploaded files"
install -d -m 750 -o aceva-api -g aceva-api /var/lib/aceva/files
usermod -aG aceva-api aceva
echo ok

step "install packages (a few minutes)"
su - aceva -c "cd '$APP_DIR' && unset NODE_ENV && npm ci --no-audit --no-fund"

step "database check (read only)"
(cd "$APP_DIR/backend" && "$NODE" --env-file=/etc/aceva/api.env "$KIT/check-db.mjs")

step "build (several minutes, wait)"
systemctl stop aceva-web aceva-api 2>/dev/null || true
printf 'NEXT_PUBLIC_API_MODE=live\nNEXT_PUBLIC_API_URL=/api/v1\nNEXT_PUBLIC_ENABLE_PHASE2=true\n' >"$APP_DIR/frontend/.env.production"
chown aceva:aceva "$APP_DIR/frontend/.env.production"
# "db:generate" only writes code. The address is a dummy: nothing connects to it.
su - aceva -c "cd '$APP_DIR' && npm run build:contracts && DATABASE_URL=postgresql://build:build@127.0.0.1:1/build npm run db:generate -w backend"
su - aceva -c "cd '$APP_DIR' && nice -n 10 npm run build"

step services
install -m 644 "$KIT/aceva-api.service" /etc/systemd/system/aceva-api.service
install -m 644 "$KIT/aceva-web.service" /etc/systemd/system/aceva-web.service
systemctl daemon-reload
systemctl enable aceva-api aceva-web
systemctl restart aceva-api aceva-web
for _ in $(seq 1 60); do
  if curl -fsS -m 5 http://127.0.0.1:4000/api/v1/health 2>/dev/null | grep -q '"status":"ok"'; then break; fi
  sleep 2
done
curl -fsS -m 10 http://127.0.0.1:4000/api/v1/health | grep '"status":"ok"'
echo
for _ in $(seq 1 30); do
  if [ "$(code http://127.0.0.1:3100/login)" = 200 ]; then break; fi
  sleep 2
done
[ "$(code http://127.0.0.1:3100/login)" = 200 ]
echo "website answers"

step "who may open the site"
cp /etc/nginx/snippets/aceva-team-only.conf /root/aceva-team-only.conf.before
printf 'allow 127.0.0.1;\nallow %s;\nallow %s;\ndeny all;\n' "$SERVER_IP" "$TESTER_IP" >/etc/nginx/snippets/aceva-team-only.conf
if ! nginx -t; then
  cp /root/aceva-team-only.conf.before /etc/nginx/snippets/aceva-team-only.conf
  false
fi
systemctl reload nginx

step "final checks"
for path in /api/v1/health /login /api/docs /api/Docs; do echo "$path -> $(code "https://$SITE$path")"; done
ss -ltn | awk '$4 ~ /:(3000|3001|3002|3100|4000)$/ {print "listening on " $4}'
systemctl --no-pager is-active nginx pm2-deploy redis-server clamav-daemon aceva-api aceva-web
free -h
echo
echo "== DONE: open https://$SITE from the tester's computer =="
