#!/usr/bin/env bash
# Rehearses deploy/live on a throw-away Linux machine (the workflow "Deploy rehearsal"): it makes a server like the
# live one, installs, and counts failed requests through Nginx during updates. NEVER run it on a real server.
#   rehearse.sh <checkout> <Node folder> <commit the server runs today> <commit to put live>
# The results are written as GitHub annotations, so they can be read without signing in.
set -Eeuo pipefail
[ "${ACEVA_REHEARSAL:-}" = yes ] || { echo "For a throw-away machine only."; exit 1; }

WORK="$1" NODE_HOME="$2" BASE="$3" NEW="$4"
APP=/home/aceva/Aceva-CRM
RELEASES=/home/aceva/releases
DB=postgresql://aceva_app:ci_only_password@127.0.0.1:5432/aceva_dev
LOG=/tmp/rehearsal.log
FAILED=0
exec > >(tee -a "$LOG") 2>&1

say() { echo; echo "######## $*"; }
result() { echo "::notice title=$1::$2"; }
bad() { echo "::error title=$1::$2"; FAILED=1; }
expect() { if [ "$2" = "$3" ]; then echo "ok: $1"; else bad "$1" "got '$2', expected '$3'"; fi; }
annotate() { # title file
  echo "::error title=$1::$(tail -n 30 "$2" 2>/dev/null | sed 's/%/%25/g' | awk '{printf "%s%%0A", $0}')"
}
trap 'sleep 1; journalctl -u aceva-api -u aceva-web -u aceva-deploy -n 40 --no-pager >/tmp/journal.log 2>&1 || true; annotate "stopped at line $LINENO" "$LOG"; annotate journal /tmp/journal.log' ERR

as_aceva() { su - aceva -c "$1"; }
code() { curl -s -o /dev/null -m 90 -w '%{http_code}' "http://127.0.0.1:8080$1" || true; }
live() { cat "$RELEASES/current/.aceva-version" 2>/dev/null || true; }
news() { sed -n 2p /var/lib/aceva-deploy/status; }
passed() { install -d "/srv/api/commits/$1"; echo '{"statuses":[{"context":"aceva/tested","state":"success"}]}' >"/srv/api/commits/$1/status"; }

# Four visitors asking all the time, through Nginx. A line per request: time, status, seconds waited, address.
hammer_start() {
  : >/tmp/hammer.log
  rm -f /tmp/hammer.stop
  HAMMERS=()
  for _ in 1 2 3 4; do
    (while [ ! -f /tmp/hammer.stop ]; do
      for path in /api/v1/health /login; do
        echo "$(date +%T) $(curl -s -o /dev/null -m 90 -w '%{http_code} %{time_total}' "http://127.0.0.1:8080$path" || true) $path" >>/tmp/hammer.log
      done
      sleep 0.2
    done) &
    HAMMERS+=($!)
  done
}
hammer_stop() {
  touch /tmp/hammer.stop
  wait "${HAMMERS[@]}"
  TOTAL="$(wc -l </tmp/hammer.log)"
  FAILS="$(awk '$2 != 200' /tmp/hammer.log | wc -l)"
  SLOWEST="$(awk '$3 > max {max = $3} END {printf "%.1f", max}' /tmp/hammer.log)"
  TYPICAL95="$(awk '{print $3}' /tmp/hammer.log | sort -n | awk '{t[NR] = $1} END {printf "%.2f", t[int(NR * 0.95) + 1]}')"
  FAILURES="$(awk '$2 != 200 {print $2}' /tmp/hammer.log | sort | uniq -c | tr '\n' ' ')"
}

say "a server like the live one"
# The live server has two processors; the runner has more. Switch the extra ones off (best effort).
for cpu in 2 3 4 5 6 7; do echo 0 >"/sys/devices/system/cpu/cpu$cpu/online" 2>/dev/null || true; done
echo "processors online: $(nproc)"
command -v nginx >/dev/null || { apt-get update -qq && apt-get install -y -qq nginx >/dev/null; }
cp -a "$NODE_HOME" /opt/aceva-node24
git config --system --add safe.directory '*'
useradd -m -s /bin/bash aceva
useradd -r -s /usr/sbin/nologin aceva-api
useradd -r -s /usr/sbin/nologin aceva-web
chmod 711 /home/aceva
# shellcheck disable=SC2016
echo 'export PATH=/opt/aceva-node24/bin:$PATH' >>/home/aceva/.profile
install -d /etc/aceva /srv/api
install -d -o aceva-api -g aceva-api -m 750 /var/lib/aceva/files
usermod -aG aceva-api aceva

git clone -q --bare --no-hardlinks "$WORK" /srv/origin.git
git -C /srv/origin.git update-ref refs/heads/main "$BASE"
git -C /srv/origin.git symbolic-ref HEAD refs/heads/main
chown -R aceva:aceva /srv/origin.git
as_aceva "git clone -q /srv/origin.git $APP"

say "build and start today's version the old way"
cat >/etc/aceva/api.env <<EOF
NODE_ENV=production
PORT=4000
CORS_ORIGIN=https://rehearsal.invalid
APP_URL=https://rehearsal.invalid
DATABASE_URL=$DB
REDIS_URL=redis://127.0.0.1:6379
DATA_ENCRYPTION_KEY=$(openssl rand -base64 32)
SALES_DNC_HMAC_KEY=$(openssl rand -base64 32)
FILE_STORAGE_ROOT=/var/lib/aceva/files
TRUST_PROXY=1
MAIL_FROM="Aceva <no-reply@rehearsal.invalid>"
COMPANY_DAY_FROM=2026-01-01
EOF
chmod 600 /etc/aceva/api.env
printf 'NEXT_PUBLIC_API_MODE=live\nNEXT_PUBLIC_API_URL=/api/v1\nNEXT_PUBLIC_ENABLE_PHASE2=true\n' >"$APP/frontend/.env.production"
chown aceva:aceva "$APP/frontend/.env.production"
as_aceva "cd $APP && umask 022 && npm ci --no-audit --no-fund && npm run build:contracts && DATABASE_URL=$DB npm run db:generate -w backend && npm run build"
as_aceva "cd $APP/backend && DATABASE_URL=$DB npm run db:migrate"
install -m 644 "$APP/deploy/staging/aceva-api.service" "$APP/deploy/staging/aceva-web.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable -q --now aceva-api aceva-web
cat >/etc/nginx/conf.d/aceva-rehearsal.conf <<'EOF'
server {
  listen 127.0.0.1:8080;
  location /api/ { proxy_pass http://127.0.0.1:4000; proxy_set_header Host $host; }
  location / { proxy_pass http://127.0.0.1:3100; proxy_set_header Host $host; }
}
EOF
systemctl restart nginx
for _ in $(seq 1 60); do
  if [ "$(code /api/v1/health)" = 200 ] && [ "$(code /login)" = 200 ]; then break; fi
  sleep 2
done
expect "today's version answers" "$(code /api/v1/health) $(code /login)" "200 200"
printf 'SOURCE=/srv/origin.git\nAPI=file:///srv/api\n' >/etc/aceva/deploy.conf

say "install"
git -C /srv/origin.git update-ref refs/heads/main "$NEW"
passed "$NEW"
git -C /srv/origin.git show "$NEW:deploy/live/install.sh" >/root/aceva-install.sh
hammer_start
bash /root/aceva-install.sh
hammer_stop
systemctl stop aceva-deploy.timer
flock /run/aceva-deploy.lock true
sleep 1
expect "the new version is live after installing" "$(live)" "$NEW"
expect "version.txt" "$(curl -s -m 30 http://127.0.0.1:8080/version.txt)" "${NEW:0:7}"
result "install" "$(nproc) processors; $TOTAL requests while installing and building, $FAILS failed (the one-time change of the ports) $FAILURES; longest wait ${SLOWEST}s"
result "the installer's own proof" "$(grep 'requests during a restart' "$LOG" | tr '\n' ' ')"

say "an ordinary update, run the way the timer runs it"
as_aceva "git clone -q /srv/origin.git /home/aceva/dev && git -C /home/aceva/dev config user.email rehearsal@rehearsal.invalid && git -C /home/aceva/dev config user.name rehearsal"
publish() { as_aceva "cd /home/aceva/dev && git add -A && git commit -q --allow-empty -m '$1' && git push -q -f origin main"; git -C /srv/origin.git rev-parse main; }
as_aceva "echo one >>/home/aceva/dev/docs/rehearsal.txt"
TWO="$(publish second)"
passed "$TWO"
hammer_start
# While the build runs, read the limits it runs under.
rm -f /tmp/build-limits.txt
(for _ in $(seq 1 1200); do
  if systemctl is-active --quiet aceva-build; then
    sleep 3
    {
      systemctl show aceva-build -p CPUQuotaPerSecUSec -p CPUWeight -p Nice -p User
      echo "cpu.max=$(cat /sys/fs/cgroup/system.slice/aceva-build.service/cpu.max 2>/dev/null)"
    } >/tmp/build-limits.txt 2>&1
    break
  fi
  sleep 0.5
done) &
LIMITS=$!
STARTED=$SECONDS
systemctl start aceva-deploy.service
UPDATE_SECONDS=$((SECONDS - STARTED))
wait "$LIMITS"
hammer_stop
expect "the second version is live" "$(live)" "$TWO"
expect "failed requests during an ordinary update" "$FAILS" 0
result "ordinary update" "$TOTAL requests during the update ($(nproc) processors, took ${UPDATE_SECONDS}s), $FAILS failed $FAILURES; longest wait ${SLOWEST}s, 95 percent of requests waited under ${TYPICAL95}s"
LIMITS_TEXT="$(tr '\n' ' ' </tmp/build-limits.txt 2>/dev/null || true)"
result "limits on the build" "$LIMITS_TEXT"
expect "the build is limited to one processor" "$(echo "$LIMITS_TEXT" | grep -c 'CPUQuotaPerSecUSec=1s' || true)" 1
expect "the build has the lowest priority" "$(echo "$LIMITS_TEXT" | grep -c 'Nice=19' || true)" 1
expect "the build runs as the build user" "$(echo "$LIMITS_TEXT" | grep -c 'User=aceva ' || true)" 1
old_file="$(grep '_buildManifest.js' "$RELEASES/previous/.aceva-own-static" | head -n 1)"
expect "a script file of the previous version is still served" "$(code "/_next/static/${old_file#./}")" 200

say "an update whose API does not start"
sed -i "/^async function bootstrap/a\\  if (process.env.NODE_ENV === 'production') throw new Error('rehearsal: broken on purpose');" /home/aceva/dev/backend/src/main.ts
THREE="$(publish broken)"
passed "$THREE"
hammer_start
if /usr/local/sbin/aceva-deploy; then bad "broken version" "it was reported as fine"; fi
hammer_stop
expect "the previous version is kept" "$(live)" "$TWO"
expect "failed requests during a broken update" "$FAILS" 0
result "broken update" "$TOTAL requests, $FAILS failed $FAILURES; longest wait ${SLOWEST}s; status: $(news)"

say "an update that needs a database change that was not made"
as_aceva "git -C /home/aceva/dev reset -q --hard HEAD~1"
as_aceva "mkdir -p /home/aceva/dev/backend/prisma/migrations/29990101000000_rehearsal && echo 'select 1;' >/home/aceva/dev/backend/prisma/migrations/29990101000000_rehearsal/migration.sql"
FOUR="$(publish database)"
passed "$FOUR"
/usr/local/sbin/aceva-deploy
expect "a version with a missing database update is held" "$(live)" "$TWO"
expect "the status says why" "$(news | grep -c 'database does not have')" 1
result "database change not made" "$(news)"

say "an update whose tests failed"
as_aceva "git -C /home/aceva/dev reset -q --hard HEAD~1"
as_aceva "echo two >>/home/aceva/dev/docs/rehearsal.txt"
FIVE="$(publish untested)"
install -d "/srv/api/commits/$FIVE"
echo '{"statuses":[]}' >"/srv/api/commits/$FIVE/status"
echo '{"check_runs":[{"name":"check","status":"completed","conclusion":"failure"}]}' >"/srv/api/commits/$FIVE/check-runs"
/usr/local/sbin/aceva-deploy
expect "a version with failed tests is not used" "$(live)" "$TWO"
result "failed tests" "$(news)"

say "rollback"
hammer_start
/usr/local/sbin/aceva-deploy rollback
hammer_stop
expect "rollback returns to the version before" "$(live)" "$NEW"
expect "failed requests during a rollback" "$FAILS" 0
result "rollback" "$TOTAL requests, $FAILS failed $FAILURES; longest wait ${SLOWEST}s"
say "the setup run a second time on a server that already has it"
API_PID="$(systemctl show aceva-api -p MainPID --value)"
WEB_PID="$(systemctl show aceva-web -p MainPID --value)"
echo "# a marker, to see that the program file is replaced" >>/usr/local/sbin/aceva-deploy
hammer_start
bash /root/aceva-install.sh
hammer_stop
expect "the API was not restarted" "$(systemctl show aceva-api -p MainPID --value)" "$API_PID"
expect "the website was not restarted" "$(systemctl show aceva-web -p MainPID --value)" "$WEB_PID"
expect "the program file was replaced" "$(grep -c '^# a marker' /usr/local/sbin/aceva-deploy || true)" 0
expect "failed requests while the setup ran again" "$FAILS" 0
sleep 1
expect "the restart test was skipped" "$(grep -c '^skipped: the ports were already in place$' "$LOG" || true)" 1
result "setup run again" "$TOTAL requests, $FAILS failed $FAILURES; API and website kept running (same process numbers)"
expect "the timer is switched on at boot" "$(systemctl is-enabled aceva-deploy.timer)" enabled
/usr/local/sbin/aceva-deploy status

if [ "$FAILED" != 0 ]; then
  sleep 1
  journalctl -u aceva-api -u aceva-web -u aceva-deploy -n 40 --no-pager >/tmp/journal.log 2>&1 || true
  annotate "end of the log" "$LOG"
  annotate journal /tmp/journal.log
fi
exit "$FAILED"
