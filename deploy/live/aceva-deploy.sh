#!/usr/bin/env bash
# aceva-deploy: puts the newest version of the main branch on this server while the site keeps serving.
#
#   aceva-deploy            what the timer runs: put main live if it is new and ready
#   aceva-deploy status     what is running, and why a newer version is or is not
#   aceva-deploy retry      try again a version that failed or was rolled back
#   aceva-deploy rollback   go back to the previous version and stay there until main changes
#   aceva-deploy restart    restart the running version and wait until it answers
#
# A new version is built in a folder of its own while the old one keeps serving. It is used only when its tests passed
# on GitHub and its database updates are already in the database. If it does not answer, the previous one comes back.
#
# deploy/live/install.sh puts this file on the server. A push never changes it: what runs as root changes only when
# the installer is run again. The code of a new version runs as the accounts aceva (build) and aceva-api/aceva-web.
set -Eeuo pipefail

APP=/home/aceva/Aceva-CRM     # the git folder the server already has: new versions are downloaded into it
RELEASES=/home/aceva/releases # one folder per version; "current" is the one that runs
STATE=/var/lib/aceva-deploy
LIB=/usr/local/lib/aceva-deploy
ENVF=/etc/aceva/api.env
SOURCE=https://github.com/AcevaOrg/Aceva-CRM.git
API=https://api.github.com/repos/AcevaOrg/Aceva-CRM
NODE=/opt/aceva-node24/bin/node
BUILD_USER=aceva
API_PORT=4000
WEB_PORT=3100
SPARE_PORT=3199
HEALTH_SECONDS=90
MIN_DISK_KB=4194304
MIN_MEMORY_KB=1572864
BUILD_CPU_QUOTA=100% # the build may use this much of ONE processor: 100% leaves the other of the server's two to the sites
CONFIG="${ACEVA_DEPLOY_CONFIG:-/etc/aceva/deploy.conf}" # only the rehearsal writes one
# shellcheck disable=SC1090
[ ! -f "$CONFIG" ] || . "$CONFIG"

# fd 9 is the lock: a program that outlives the build must not keep it.
as_build() { su - "$BUILD_USER" -c "$1" 9>&-; }
version_of() { cat "$1/.aceva-version" 2>/dev/null || true; }
short() { printf '%s' "${1:0:7}"; }
describe() { local v; v="$(version_of "$1")"; if [ -n "$v" ]; then echo "version $(short "$v")"; else echo "the original folder"; fi; }

# The last thing worth knowing, kept for "status". Written and logged only when it changes.
note() {
  if [ "$(sed -n 2p "$STATE/status" 2>/dev/null || true)" != "$*" ]; then
    printf '%s\n%s\n' "$(TZ=PKT-5 date '+%d %b %Y, %I:%M %p') (Pakistan)" "$*" >"$STATE/status"
    echo "$*"
  fi
}

# Changes which folder a name such as "current" stands for, in one step.
point() { ln -sfn "$2" "$RELEASES/$1.new" && mv -T "$RELEASES/$1.new" "$RELEASES/$1"; }

api_answers() { curl -fsS -m 5 "http://127.0.0.1:$API_PORT/api/v1/health" 2>/dev/null | grep '"status":"ok"' >/dev/null; }
web_answers() { [ "$(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$WEB_PORT/login" || true)" = 200 ]; }

# Is the running program of this service the one from this folder?
runs_from() {
  local pid
  pid="$(systemctl show "$1" -p MainPID --value)"
  [ "${pid:-0}" -gt 0 ] && [ "$(readlink -f "/proc/$pid/cwd")" = "$(readlink -f "$2")" ]
}

wait_for() { # service folder check
  local end=$((SECONDS + HEALTH_SECONDS))
  while [ "$SECONDS" -lt "$end" ]; do
    if "$3" && runs_from "$1" "$2"; then return 0; fi
    # It has crashed twice: waiting longer only keeps visitors waiting.
    [ "$(systemctl show "$1" -p NRestarts --value)" -lt 2 ] || return 1
    sleep 1
  done
  return 1
}

restart_on() { # name of the version folder
  local root="$RELEASES/$1" unit
  for unit in aceva-api aceva-web; do
    systemctl reset-failed "$unit.service" "$unit.socket" 2>/dev/null || true
    if ! systemctl is-active --quiet "$unit.socket"; then
      systemctl stop "$unit.service" && systemctl start "$unit.socket" || return 1
    fi
  done
  systemctl restart aceva-api && wait_for aceva-api "$root/backend" api_answers &&
    systemctl restart aceva-web && wait_for aceva-web "$root/frontend" web_answers
}

# 0: the tests passed. 1: they have not finished, or GitHub could not be asked. 2: they failed.
tested() {
  local sha="$1"
  curl -fsS -m 30 -o "$STATE/github-status.json" "$API/commits/$sha/status" || return 1
  # Set by the workflow "Auto-merge to main" on exactly the code it tested.
  if "$NODE" -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1]));
      process.exit((s.statuses || []).some((x) => x.context === "aceva/tested" && x.state === "success") ? 0 : 1)' "$STATE/github-status.json"; then
    return 0
  fi
  # A pull request merged by hand: the workflow "CI" runs on main, its job is called "check".
  curl -fsS -m 30 -o "$STATE/github-checks.json" "$API/commits/$sha/check-runs" || return 1
  "$NODE" -e 'const all = JSON.parse(require("fs").readFileSync(process.argv[1])).check_runs || [];
      const runs = all.filter((r) => r.name === "check");
      if (!runs.length || runs.some((r) => r.status !== "completed")) process.exit(1);
      process.exit(runs.every((r) => r.conclusion === "success") ? 0 : 2)' "$STATE/github-checks.json"
}

# The files of one version, without the git history.
export_version() { # sha folder
  local sha="$1" dir="$2"
  as_build "git -C '$APP' cat-file -e '$sha^{commit}'" 2>/dev/null ||
    as_build "GIT_TERMINAL_PROMPT=0 timeout 300 git -C '$APP' fetch -q '$SOURCE' main" || return 1
  rm -rf "$dir" && install -d -o "$BUILD_USER" -g "$BUILD_USER" -m 755 "$dir" || return 1
  as_build "set -o pipefail && umask 022 && git -C '$APP' archive $sha | tar -x -C '$dir' && echo $sha >'$dir/.aceva-version'"
}

# Prints the database updates the new version needs and the database does not have (exit 3 when there are any).
missing_updates() {
  systemd-run --quiet --wait --pipe --collect -p User=aceva-api -p Group=aceva-api -p "EnvironmentFile=$ENVF" \
    "$NODE" "$LIB/check-migrations.mjs" "$1" "$RELEASES/current"
}

# The build runs in a unit of its own with the lowest priority for processor and disk, at most BUILD_CPU_QUOTA of one
# processor and a time limit, so the sites keep answering quickly while a new version is built. It does not matter how
# this program was started.
as_build_limited() { # command
  systemctl stop aceva-build.service 2>/dev/null || true
  systemd-run --quiet --wait --pipe --collect --unit=aceva-build \
    -p "User=$BUILD_USER" -p "Group=$BUILD_USER" -p UMask=0022 \
    -p "CPUQuota=$BUILD_CPU_QUOTA" -p CPUWeight=10 -p Nice=19 -p IOSchedulingClass=idle -p IOWeight=10 \
    -p RuntimeMaxSec=2700 -p "Environment=PATH=$(dirname "$NODE"):/usr/local/bin:/usr/bin:/bin" \
    bash -c "$1" 9>&-
}

build() { # folder sha
  local dir="$1" sha="$2"
  install -o "$BUILD_USER" -g "$BUILD_USER" -m 644 "$RELEASES/current/frontend/.env.production" "$dir/frontend/.env.production" || return 1
  # "db:generate" only writes code. The address is a dummy: nothing connects to it.
  as_build_limited "cd '$dir' && unset NODE_ENV && npm ci --no-audit --no-fund && npm run build:contracts &&
    DATABASE_URL=postgresql://build:build@127.0.0.1:1/build npm run db:generate -w backend && npm run build" || return 1
  # https://<site>/version.txt says which version is live.
  as_build "umask 022 && mkdir -p '$dir/frontend/public' && echo ${sha:0:7} >'$dir/frontend/public/version.txt'"
}

# A browser tab opened before the update still asks for the old version's script files, so they are copied along.
keep_old_files() { # new folder
  local new="$1/frontend/.next/static" old="$RELEASES/current/frontend/.next/static" list="$RELEASES/current/.aceva-own-static"
  as_build "cd '$new' && find . -type f >'$1/.aceva-own-static'" || return 1
  [ -d "$old" ] || return 0
  if [ -f "$list" ]; then
    as_build "set -o pipefail && tar -C '$old' -cf - -T '$list' | tar -C '$new' -xf - --skip-old-files"
  else
    as_build "set -o pipefail && tar -C '$old' -cf - . | tar -C '$new' -xf - --skip-old-files"
  fi
}

# The new website is started once on a spare port before any visitor is sent to it.
web_starts() { # folder
  local dir="$1" result=1
  if curl -s -o /dev/null -m 3 "http://127.0.0.1:$SPARE_PORT/"; then
    echo "(port $SPARE_PORT is in use by something else: the trial start is skipped)"
    return 0
  fi
  systemd-run --quiet --collect --unit=aceva-web-trial -p User=aceva-web -p Group=aceva-web \
    -p "WorkingDirectory=$dir/frontend" -p Environment=NODE_ENV=production \
    "$NODE" "$dir/frontend/node_modules/next/dist/bin/next" start -H 127.0.0.1 -p "$SPARE_PORT" || return 1
  for _ in $(seq 1 60); do
    if [ "$(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$SPARE_PORT/login" || true)" = 200 ]; then
      result=0
      break
    fi
    sleep 1
  done
  systemctl stop aceva-web-trial 2>/dev/null || true
  return "$result"
}

enough_room() { # sha
  if [ "$(df -Pk "$RELEASES" | awk 'NR==2 {print $4}')" -le "$MIN_DISK_KB" ]; then
    note "Version $(short "$1") waits: less than $((MIN_DISK_KB / 1048576)) GB of disk space is free."
    return 1
  fi
  if [ "$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)" -le "$MIN_MEMORY_KB" ]; then
    note "Version $(short "$1") waits: the server has too little free memory to build it right now."
    return 1
  fi
}

# A build can fail because the network did: it gets two tries before it is left alone.
build_failed() { # sha reason
  local tries=1
  if [ "$(cut -d' ' -f1 "$STATE/attempts" 2>/dev/null || true)" = "$1" ]; then tries=$(($(cut -d' ' -f2 "$STATE/attempts") + 1)); fi
  echo "$1 $tries" >"$STATE/attempts"
  if [ "$tries" -ge 2 ]; then
    echo "$1" >"$STATE/skip"
    note "Version $(short "$1") is NOT live: $2 (tried twice). The old version keeps running. After a fix: push again, or: aceva-deploy retry"
  else
    note "Version $(short "$1") is not live yet: $2. It will be tried once more. The old version keeps running."
  fi
}

# Keeps the running version and the one before it.
tidy() {
  local now before path name
  now="$(readlink "$RELEASES/current")"
  before="$(readlink "$RELEASES/previous" 2>/dev/null || true)"
  for path in "$RELEASES"/*; do
    name="${path##*/}"
    [[ "$name" =~ ^[0-9a-f]{12}$ ]] || continue
    [ "$name" = "$now" ] || [ "$name" = "$before" ] || rm -rf "${RELEASES:?}/$name"
  done
}

deploy() {
  local sha name dir previous older result=0 missing
  sha="$(as_build "timeout 60 git ls-remote '$SOURCE' refs/heads/main" | awk '{print $1}' || true)"
  if ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    note "GitHub could not be reached. The running version stays."
    return 0
  fi
  if [ "$sha" = "$(version_of "$RELEASES/current")" ]; then
    note "Version $(short "$sha") is live (the newest on main)."
    return 0
  fi
  # Failed or rolled back before: the status already says so.
  [ "$sha" != "$(cat "$STATE/skip" 2>/dev/null || true)" ] || return 0
  tested "$sha" || result=$?
  if [ "$result" = 2 ]; then
    note "Version $(short "$sha") is NOT put live: its tests failed on GitHub."
    return 0
  elif [ "$result" != 0 ]; then
    note "Version $(short "$sha") waits: its tests on GitHub have not finished."
    return 0
  fi

  name="${sha:0:12}"
  dir="$RELEASES/$name"
  if [ ! -f "$dir/.aceva-built" ]; then
    if [ "$(version_of "$dir")" != "$sha" ] && ! export_version "$sha" "$dir"; then
      rm -rf "$dir"
      note "Version $(short "$sha") waits: it could not be downloaded."
      return 0
    fi
    result=0
    missing="$(missing_updates "$dir")" || result=$?
    if [ "$result" = 3 ]; then
      note "Version $(short "$sha") waits: the database does not have these updates yet: $missing"
      return 0
    elif [ "$result" != 0 ]; then
      note "Version $(short "$sha") waits: the database could not be checked."
      return 0
    fi
    enough_room "$sha" || return 0
    echo "Building version $(short "$sha"). The site keeps serving $(describe "$RELEASES/current")."
    if ! build "$dir" "$sha"; then
      build_failed "$sha" "it did not build"
      return 1
    fi
    keep_old_files "$dir" || echo "(the old script files could not be copied along)"
    if ! web_starts "$dir"; then
      build_failed "$sha" "its website did not start"
      return 1
    fi
    touch "$dir/.aceva-built"
  fi

  previous="$(readlink "$RELEASES/current")"
  older="$(readlink "$RELEASES/previous" 2>/dev/null || true)"
  point previous "$previous"
  point current "$name"
  if restart_on "$name"; then
    rm -f "$STATE/skip" "$STATE/attempts"
    note "Version $(short "$sha") is live (the newest on main)."
    tidy
    return 0
  fi
  journalctl -u aceva-api -u aceva-web -n 30 --no-pager || true
  point current "$previous"
  # "previous" goes back too: it must stay a version that can be rolled back to.
  if [ -n "$older" ]; then point previous "$older"; else rm -f "$RELEASES/previous"; fi
  echo "$sha" >"$STATE/skip"
  if restart_on "$previous"; then
    note "Version $(short "$sha") is NOT live: it did not answer. $(describe "$RELEASES/current") is running again."
  else
    note "PROBLEM: version $(short "$sha") did not answer, and the previous one did not come back either."
  fi
  return 1
}

rollback() {
  local now back
  now="$(readlink "$RELEASES/current")"
  back="$(readlink "$RELEASES/previous" 2>/dev/null || true)"
  if [ -z "$back" ] || [ "$back" = "$now" ]; then
    echo "There is no previous version to go back to."
    return 1
  fi
  version_of "$RELEASES/current" >"$STATE/skip"
  point current "$back"
  point previous "$now"
  if restart_on "$back"; then
    note "Rolled back: $(describe "$RELEASES/current") is running. The newer one stays off until main changes, or: aceva-deploy retry"
  else
    note "PROBLEM: the rollback did not answer."
    return 1
  fi
}

status() {
  echo "Running now: $(describe "$RELEASES/current")"
  if [ -L "$RELEASES/previous" ]; then echo "Before that: $(describe "$RELEASES/previous")"; fi
  if [ -f "$STATE/status" ]; then
    echo "Last news ($(sed -n 1p "$STATE/status")):"
    echo "  $(sed -n 2p "$STATE/status")"
  fi
  echo "API: $(systemctl is-active aceva-api || true), website: $(systemctl is-active aceva-web || true), automatic updates: $(systemctl is-active aceva-deploy.timer || true)"
}

[ "$(id -u)" = 0 ] || { echo "Run this as root."; exit 1; }
command="${1:-run}"
if [ "$command" = status ]; then
  status
  exit 0
fi
exec 9>/run/aceva-deploy.lock
if ! flock -n 9; then
  echo "An update is already running."
  exit 0
fi
case "$command" in
  run) deploy ;;
  retry)
    rm -f "$STATE/skip" "$STATE/attempts"
    deploy
    ;;
  rollback) rollback ;;
  restart) restart_on "$(readlink "$RELEASES/current")" ;;
  *)
    echo "usage: aceva-deploy [status|retry|rollback|restart]"
    exit 2
    ;;
esac
