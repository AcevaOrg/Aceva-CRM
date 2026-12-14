# Deploy Aceva on a KVM 2 VPS that already hosts other websites

For the person who deploys. Written on 2026-11-27 from the code in the repository and from
[SUPABASE-SETUP.md](SUPABASE-SETUP.md). **These commands have not been run on the server yet.** Fix this file with what
you find.

**PC** means PowerShell on your computer. **VPS** means bash on the server, signed in as the user `aceva` unless a step
says otherwise. Replace everything in `<angle brackets>`. Edit files with `nano` (Ctrl+O, Enter, Ctrl+X).

---

## 0. Read this first

**The server on 2026-11-27**, from the Hostinger account. Nothing inside the server was checked.

| Item | Found |
|---|---|
| Plan and place | KVM 2 (2 vCPU, 8 GB RAM, 100 GB disk), Mumbai. The Supabase project is in Mumbai too |
| System | **Ubuntu 26.04 LTS** |
| Use in the 7 days before | Memory at most about 2.2 GB, disk about 8.4 GB, processor mostly near 1% |
| Other websites | At least two live domains point to this server |
| Hostinger firewall | A rule set exists, but the server record shows **none attached** |
| Ports, tested from one outside PC | 22, 80 and 443 open. 3000 to 3002 and 4000 gave no answer |
| Hostinger backups | Weekly. Two kept, the newest from 22 November, stored in Malaysia |
| Snapshot | None |

**From the server's own terminal, the same day** (Ubuntu 26.04.1):

| Item | Found |
|---|---|
| Free room | 5.5 GB of memory available, 88 GB of disk free |
| Swap | **None.** Add it (4.3) |
| Ports for Aceva | Nothing listened on 3100, 4000, 3310, 6379, 1025 or 8025 |
| Other websites | Three Next.js apps, run by the user `deploy` with PM2 (service `pm2-deploy`). 3001 and 3002 listen only inside the server. **3000 listens on all addresses**, so it relies on the firewall |
| Firewall | `ufw` is **active**. Incoming is denied except 22, 80 and 443, for IPv4 and IPv6 |
| Node.js | System 22 at `/usr/bin/node`. A separate Node 24 folder is used by one of the other apps |
| Nginx and certificates | `nginx -t` passes. Sites are in `sites-enabled`, certificates come from certbot. **One site is the default server** |
| Not installed | Redis, ClamAV, Docker. No user `aceva` yet |
| Updates | 32 waiting, and **"System restart required"**. Do not do either as part of this install |

**Paste one command at a time** (a `<<'EOF'` block counts as one). In the first check, the lines pasted after a `sudo`
command did not run.

The commands in this file started from guidance for Ubuntu 24.04. They have not been tried on 26.04, which also uses a
new `sudo` (sudo-rs). Stop at the first command that behaves differently.

### 0.1 What you can do today

| Install | Today | Why |
|---|---|---|
| **Staging** (testing, demo data, team only) | Yes | It proves the server, the database connection and the build. |
| **Production** (real staff, pay and finance data) | **No** | The app is not ready. See section 15. |

### 0.2 Rules for this shared server

The server already runs Nginx on ports 80 and 443, and other websites on ports 3000 to 3002 under `/var/www`.

- **Never reinstall the operating system.** It deletes the other websites.
- Do not edit or delete their Nginx files, their folders or their services.
- Do not upgrade or replace the system's Node.js. Aceva gets its own copy (4.4).
- Do not change the settings of a Redis that is already running.
- Do not enable or change a firewall, change SSH settings or run `apt upgrade` as part of this install. Each one can
  take the other websites down or lock someone out. Plan them as separate work.
- Reload Nginx (`reload`, not `restart`), and only after `nginx -t` passes.

### 0.3 Where the old guide is wrong for this server

Use SUPABASE-SETUP.md **only for the sections this file points to**. Do not follow these parts of it here:

| Old guide | Problem | Use instead |
|---|---|---|
| Website on port 3000 (9.3, 9.5) | Port 3000 is taken | Port 3100 |
| `rm /etc/nginx/sites-enabled/default` (9.5) | May remove a site that is in use | Add one new file only (11) |
| 7.1: `apt upgrade`, `ufw enable`, SSH hardening | Written for an empty server | Sections 2 and 4 |
| 7.2: Node.js from NodeSource | Replaces the system Node.js | Section 4.4 |
| 9.1: edit `/etc/redis/redis.conf` | Breaks other apps that use Redis | Section 5 |
| API settings (9.1) | No `SALES_DNC_HMAC_KEY`. **The API will not start without it** | Section 8 |
| Nginx file (9.5) | No `/socket.io/` block, so live chat fails. The `/api/docs` block is case-sensitive | Section 11 |
| No ClamAV | Chat files stay in "scanning" and cannot be opened | Section 6 |
| Website build in `mock` mode with m1 to m9 (9.2) | Later modules show demo data | Section 9 |
| "18 migrations" (7.6, 7.7) | `main` has 35 on 2026-11-27 | Section 7 |
| Backups name one key to keep (10) | There are two keys | Section 13 |
| 12.1: build while the site runs | `npm ci` removes files the running app uses | Section 14 |

---

## 1. What you need

- [x] The site address `flow.acevatech.com` (DNS record added on 2026-11-27). It is the test site first. **The IP
      address alone is not enough:** in production mode the sign-in cookie works only over HTTPS.
- [ ] Root or `sudo` access to the VPS, and its public IPv4 address.
- [ ] Access to the GitHub repository settings (to add a read-only deploy key).
- [ ] The existing Supabase project `Aceva-CRM`, which the owner chose for the test site. Read 8.0 first.
- [ ] A password manager for the keys and passwords.
- [ ] The public IP address of each tester (staging is closed to everyone else).
- [ ] A quiet hour, and someone who knows the other websites.

**Size.** KVM 2 is sold as 2 vCPU, 8 GB RAM and 100 GB disk (check your hPanel). That can run Aceva, but the other
websites share it, so check what is free (section 2).

---

## 2. Check the server (this changes nothing)

**VPS**, as a user with `sudo`:

```bash
head -2 /etc/os-release
nproc; free -h; swapon --show; df -h /
sudo ss -ltnp
command -v node && node -v
sudo nginx -t
sudo nginx -T 2>/dev/null | grep -E '^\s*(listen|server_name)|configuration file'
sudo ufw status verbose
systemctl list-units --type=service --state=running --no-pager
command -v docker && sudo docker ps
id aceva
```

If the other apps run under PM2, also run `pm2 list` as the user who owns them.

**Stop and get advice before section 4 if any of these is true:**

| Finding | Why it matters |
|---|---|
| Something already listens on **3100** or **4000** | Aceva needs them. Pick other ports and change every place that uses them. |
| Something listens on **3310** | Wanted by ClamAV. Find out what it is. |
| Redis already listens on **6379** | Do not edit it (section 5). |
| A control panel manages Nginx (CloudPanel, CyberPanel, Plesk and others) | It can overwrite hand-made files. Create the site through the panel. |
| Less than about 4 GB of memory is `available` | ClamAV alone can need about 2.4 GB while it reloads its signatures, and the website build needs more on top. (The 4 GB figure is an estimate.) |
| Less than about 15 GB of disk is free | Code, build, signatures, files and backups need room. (Estimate.) |
| `ufw` is **inactive** and no provider firewall is on | The API listens on all interfaces. Port 4000 would be open to the internet. |
| The operating system is not Ubuntu 26.04 | It differs from what was found on 2026-11-27. |

**About the firewall.** On 2026-11-27 no Hostinger firewall was attached, and `ufw` on the server was active and
allowed only 22, 80 and 443. **So this install needs no firewall change.** Confirm with `sudo ufw status verbose`. If
it is ever found off, set one up as a separate task: first allow SSH, 80, 443 and every port the other services need from outside, then enable it. The
Hostinger managed firewall (hPanel) drops everything that has no accept rule, so the same care applies. Do not attach
the existing rule set without reading it.

---

## 3. DNS

**Done on 2026-11-27:** in Namecheap, an **A** record with the host `flow` in the domain `acevatech.com` points to the
VPS IPv4 address (TTL 5 minutes). An earlier record, `acevaflow`, is not used and can be removed when the owner says so. No `AAAA` record was added. Leave the other records of `acevatech.com` alone:
the main website and the company email depend on them. Until Aceva has its own Nginx file (section 11), the new
address can show another website on this server, or a certificate warning. **PC:**

```powershell
Resolve-DnsName flow.acevatech.com
```

It must show the VPS address before you ask for a certificate (section 11).

---

## 4. Prepare the server

### 4.1 Save the current Nginx settings

```bash
sudo cp -a /etc/nginx /root/nginx-backup-$(date +%F-%H%M)
```

Also take a snapshot of the VPS in hPanel now. **It does not last:** the one taken on 2026-11-27 at 22:16 (Pakistan
time) expires 24 hours later. If you continue after that, take a new one before the next risky step (a new snapshot
replaces the old one). **Restoring a snapshot rolls back the whole server, including every other website** and
anything they saved after it was taken.

### 4.2 Users

`aceva` holds the code and runs the builds. On this server it gets **no password and no `sudo`**, and nobody signs in
to it from outside. Skip SUPABASE-SETUP.md 7.0. If `id aceva` found nothing, run this as `root`:

```bash
useradd -m -s /bin/bash aceva
adduser --system --group --no-create-home aceva-api
adduser --system --group --no-create-home aceva-web
chmod 711 /home/aceva
install -d -m 755 /etc/aceva
```

**From here on:** run every command that starts with `sudo` as `root` (leave the word `sudo` out). Run the code steps
(Git, `npm`, builds, `~/aceva-db.sh`) as `aceva`: type `su - aceva`, and `exit` to return to `root`.

No Aceva service runs as `aceva` or as root. This matters on a shared server: another website must not be able to read
Aceva's keys. **If the other websites run as root, a break-in to one of them reaches everything, Aceva included.**

### 4.3 Packages, swap and clock

**Installing a package can update others and restart running services**, including ones the other websites use. So
for every install on this server: first do a dry run (`-s`), read it, and stop if it upgrades or removes anything you
did not expect. Then install with `--no-upgrade` and with automatic restarts off. This applies to the later installs in
this file too (PostgreSQL client, Redis, ClamAV).

```bash
apt-get update
apt-get install -s --no-upgrade git curl ca-certificates openssl build-essential xz-utils netcat-openbsd rsync
NEEDRESTART_MODE=l apt-get install -y --no-upgrade git curl ca-certificates openssl build-essential xz-utils netcat-openbsd rsync
timedatectl
```

Run the third line only after the dry run has been checked. **On 2026-11-27 the dry run showed that all of these were
already installed** (0 upgraded, 0 newly installed), so nothing was installed. The accounts, the copy of the Nginx
settings and the clock check were done the same day.

`timedatectl` must show `System clock synchronized: yes`. A wrong clock makes every authenticator code fail.

**Done on this server on 2026-11-27** (4 GB, `findmnt --verify` showed no errors). If `swapon --show` prints nothing,
add 4 GB of swap:

```bash
sudo fallocate -l 4G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

### 4.4 Node.js 24 in its own folder

This leaves the system's Node.js as it is. The server also has another Node 24 folder that one of the other apps runs
on. Do not use or change either one: an update for that app must not change Aceva, and the other way round. Run this
as `root`:

```bash
mkdir -p /root/node24-dl && cd /root/node24-dl
curl -fsSLO https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt
file=$(awk '/linux-x64\.tar\.xz$/{print $2}' SHASUMS256.txt)
curl -fsSLO "https://nodejs.org/dist/latest-v24.x/$file"
grep " $file\$" SHASUMS256.txt | sha256sum -c - \
  && mkdir -p /opt/aceva-node24 \
  && tar -xJf "$file" -C /opt/aceva-node24 --strip-components=1 --no-same-owner
echo 'export PATH=/opt/aceva-node24/bin:$PATH' >> /home/aceva/.profile
su - aceva -c 'node -v'
cd /root && rm -rf /root/node24-dl
```

**Done on 2026-11-27:** Node 24.22.3 with npm 11.19.1; the system Node stayed 22.23.3. The same day's dry runs showed
that the PostgreSQL 17 client was already installed, Redis would add 3 new packages and ClamAV 7, with nothing
upgraded or removed.

The checksum line must say `OK`, and the `node -v` line must say `v24`. The `PATH` line affects only the user `aceva`.
Where the old guide says `sudo node`, run `/opt/aceva-node24/bin/node` as `root`.

### 4.5 PostgreSQL 17 client

The client only, for `psql` and `pg_dump`. No database server is installed. On 2026-11-27 this server **already had
the PostgreSQL package source** (`apt-get update` listed `resolute-pgdg`), so skip the two lines that add it
(`postgresql-common` and `apt.postgresql.org.sh`). Do the dry run of 4.3 first.

```bash
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
apt-cache policy postgresql-client-17
sudo apt install -y postgresql-client-17
psql --version
```

Ubuntu 26.04's default PostgreSQL is version 18. Install version 17 by name, as above, to match the database.
`psql --version` must say 17. If a PostgreSQL server already runs on this VPS for another website, stop and check what
adding the new package source would change for it.

---

## 5. Redis

Ubuntu 26.04 is reported to ship Redis 8 (check with `apt-cache policy redis-server`). Aceva was developed against
Redis 7 and has not been tested on 8, so check sign-in and sign-out carefully on staging.

**If nothing listened on 6379** in section 2, do the dry run of 4.3, then run this as `root`. The password is made
and stored without ever being shown. `< /dev/null` stops the installer from reading the lines pasted after it.

```bash
DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y --no-upgrade redis-server < /dev/null
[ -f /etc/redis/redis.conf ] && [ ! -e /root/aceva-redis-password ] && (umask 077; openssl rand -hex 24 > /root/aceva-redis-password) && printf '\nrequirepass %s\n' "$(cat /root/aceva-redis-password)" >> /etc/redis/redis.conf && systemctl restart redis-server && echo "REDIS PASSWORD SET" || echo "STOPPED"
echo "with password: $(REDISCLI_AUTH="$(cat /root/aceva-redis-password)" redis-cli ping)"
echo "without password: $(redis-cli ping)"
ss -ltnp | grep 6379
```

**Done on 2026-11-27** (Redis 8.0.5): `PONG` with the password, `NOAUTH` without, listening on `127.0.0.1` and `[::1]`
only. The install upgraded and removed nothing, it left service restarts for later, and the three other apps kept
running. `psql` and `pg_dump` 17.12 were already there. Do not run `apt autoremove`, which the installer suggests.

With the password it must answer `PONG`. Without it, it must refuse (`NOAUTH`). Redis must listen only on
`127.0.0.1` (and `[::1]`). The password stays in `/root/aceva-redis-password` and goes into `REDIS_URL` (8.2).

**If Redis was already running, stop here.** Another app may depend on it, and whoever can use it can also clear
Aceva's session data. The better choice is a second Redis instance for Aceva only, on another port with its own
password. Set that up once you know how the first one was installed.

---

## 6. ClamAV (virus scanning)

The API talks to ClamAV on `127.0.0.1:3310`. Ubuntu starts it with a systemd socket, which makes it ignore the
`TCPSocket` line in `clamd.conf`, so the port is added to the socket instead. If ClamAV is already installed for
another service, check how it is used before you change it.

Ubuntu 26.04 ships ClamAV 1.5, the series Aceva was tested with. **Installed and set up on 2026-11-27** (1.5.4):
`PONG`, listening only on `127.0.0.1:3310`, about 4.5 GB of memory still available and swap unused. The three other
apps kept running.

On this server a generator writes `/run/systemd/generator/clamav-daemon.socket.d/listen.conf` from `clamd.conf`. That
file first clears the list of listeners. systemd applies such files in the order of their names, so Aceva's file must
sort after `listen.conf`: it is called `zz-aceva-tcp.conf`.

```bash
DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y --no-upgrade clamav-daemon < /dev/null
systemctl --no-pager cat clamav-daemon.socket
ls -l /var/lib/clamav
```

Wait until a `main` file and a `daily` file (`.cvd` or `.cld`) are there. The daemon does not start without both. The
first download takes a few minutes (`journalctl -u clamav-freshclam -f` shows it). Then:

```bash
sudo mkdir -p /etc/systemd/system/clamav-daemon.socket.d
sudo tee /etc/systemd/system/clamav-daemon.socket.d/zz-aceva-tcp.conf >/dev/null <<'EOF'
[Socket]
ListenStream=127.0.0.1:3310
EOF
sudo systemctl daemon-reload
sudo systemctl stop clamav-daemon.service clamav-daemon.socket
sudo systemctl start clamav-daemon.socket clamav-daemon.service
sudo systemctl enable clamav-daemon
sleep 90
printf 'zPING\0' | nc -w 10 127.0.0.1 3310; echo
sudo ss -ltnp | grep 3310
```

It must answer `PONG`, and the address must be `127.0.0.1:3310`, never `0.0.0.0:3310`.

If memory is tight, set `ConcurrentDatabaseReload no` in `/etc/clamav/clamd.conf` and restart. It uses less memory, but
scans wait while the signatures reload.

The chat accepts ZIP files. The app already refuses password-protected zips itself, but ClamAV should refuse what it
cannot fully check as well: a password-protected file inside an archive, and an archive too big or too deep to scan
completely (which ClamAV would otherwise report as clean). Add these two lines to `/etc/clamav/clamd.conf` and restart:

```bash
echo 'AlertEncryptedArchive yes' | sudo tee -a /etc/clamav/clamd.conf
echo 'AlertExceedsMax yes' | sudo tee -a /etc/clamav/clamd.conf
sudo systemctl restart clamav-daemon
```

---

## 7. Get the code

**Shortcut for the test site (added 2026-11-30):** after the deploy key and the clone, `deploy/staging/install.sh` does
sections 8 to 10 for the existing database (no migrations, no seed). See `deploy/staging/README.md`. It has not been
run on a server yet.

1. Make the read-only deploy key and test it: SUPABASE-SETUP.md **7.3, steps 1 to 3**.
2. Clone and install. `NODE_ENV` must **not** be set:

```bash
cd ~
git clone git@github.com:<organization>/<repository>.git Aceva-CRM
cd Aceva-CRM
git log -1 --oneline
echo "NODE_ENV is: ${NODE_ENV:-not set}"
npm ci
npm run build:contracts
npm run db:generate -w backend
```

**What `main` holds on 2026-11-27:** not M10 to M12, not M16, and not the employee accounts and browser tab add-on.
They exist only as uncommitted work on a PC. Never copy a PC folder to the server. Deploy only commits that are pushed
to GitHub.

---

## 8. Database and API settings

### 8.0 The existing database

Checked on 2026-11-27 with read-only queries:

| Item | Found |
|---|---|
| Project | `Aceva-CRM`, Mumbai, PostgreSQL 17, **Free** plan (no Supabase backups) |
| Migrations | 19 applied, including `20261123090000_activity_browser_tab`, which `main` did not have |
| Records `main` cannot read | **309** activity records of the type `browser` |
| Data | 13 employees and 13 logins, 3 two-factor set-ups. The tables for personal details, pay and bank details are empty |
| Outside access | The `anon` and `authenticated` roles have no table rights. The security advisor showed 24 warnings, no errors |
| Limited logins (`aceva_api`, `aceva_backup`) | Not created |

**Changed on 2026-11-28:** between 00:31:30 and 00:31:59 (Pakistan time) the 18 pending migrations were applied, so
**all 37 are now in the database.** All finished, with no rollback and no error log. No backup file from before the
change was found in the usual folders. In 38 tables whose rows had been counted earlier, none had fewer rows (this
compares counts, not contents). The rows above describe the state before.

- Take a backup now: it protects the database from this point on.
- **Never edit any of these 37 migration files again**, M16 and the browser tab one included. Add new ones only.
- Two of them are only in a PC folder, not on GitHub. Commit them once the owner approves.
- In section 8.4, `~/aceva-db.sh status` should now show nothing to apply for this code.

Rules for using it:

1. **Do not run `main` as it was on 2026-11-27 against it.** Its code does not know the type `browser`, so reading those
   records can be expected to fail. The activity tables are insert-only. Deploy a pushed version that includes the
   browser tab add-on (`git log` and the migrations folder show whether it does).
2. **Use the same `DATA_ENCRYPTION_KEY` as the PC that has been using this database** (its `backend/.env`). A new key
   cannot read the two-factor set-ups. Copy it by hand. Never paste it into a chat or an e-mail.
3. **Once the server uses this database, stop running the API on any PC against it.** Two copies would both run the
   background jobs and send the mails, and each keeps uploaded files on its own disk. Files uploaded from the PC are
   not on the server.
4. **Never run `db:seed`, `seed-passwords`, `db:reset` or `db:migrate:dev` on it.**
5. **Before any migration:** take your own backup (the Free plan has none), restore it into a local scratch database, and
   rehearse the pending migrations there. The earlier rehearsal used empty tables only. A migration cannot be undone.
6. It holds test accounts and history that cannot be deleted. **Do not use it for the real launch.** Production needs a
   new project (SUPABASE-SETUP.md section 11).

### 8.1 Supabase

The project exists, so skip sections 2 to 4 of SUPABASE-SETUP.md. Follow section **5**: the two URLs and the
certificate at `/etc/aceva/supabase-ca.crt`. Step 5.3 says to do 7.0 and 7.1 first. **Do not run 7.1.** Section 4 of
this file replaces it. Do not reset the database password unless you must: the PC uses it too.

Section 6 (the limited database login) is optional for staging and **required for production**.

### 8.2 The API settings file

```bash
sudo install -m 600 -o root -g root /dev/null /etc/aceva/api.env
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
sudo nano /etc/aceva/api.env
```

The printed value is the new `SALES_DNC_HMAC_KEY` (the existing database has no do-not-contact entries yet; if a PC
already has this key set, use that one). `DATA_ENCRYPTION_KEY` is **not** new: copy it from the PC (8.0, rule 2). If
the PC also sets `DATA_ENCRYPTION_KEY_ID`, copy that too. **Save both keys in the password manager now.**

```
NODE_ENV=production
PORT=4000
CORS_ORIGIN=https://flow.acevatech.com
APP_URL=https://flow.acevatech.com
DATABASE_URL=<the app URL from SUPABASE-SETUP.md 5.4>
REDIS_URL=redis://:<redis-password>@127.0.0.1:6379
DATA_ENCRYPTION_KEY=<the key the PC uses>
SALES_DNC_HMAC_KEY=<the new key>
SALES_DNC_HMAC_KEY_ID=v1
FILE_STORAGE_ROOT=/var/lib/aceva/files
CLAMD_HOST=127.0.0.1
CLAMD_PORT=3310
TRUST_PROXY=1
SMTP_HOST=127.0.0.1
SMTP_PORT=1025
SMTP_SECURE=false
MAIL_FROM="Aceva <no-reply@acevatech.com>"
GEOIP_RANGES=
```

- `CORS_ORIGIN` and `APP_URL`: the exact address, with no slash at the end. A mismatch makes every save fail with `403`.
- Quote a value that has `#`, a space or `$`. Do not quote `DATABASE_URL`.
- Never create `backend/.env` on the server. Never set `TEST_DATABASE_URL` there.
- Do not set `API_DOCS`. In code with the 2026-11-27 fixes the API documentation is off in production unless it is
  `on`. Keep the Nginx block for `/api/docs` as well.
- `DATA_ENCRYPTION_KEY` protects 2FA secrets, CNIC and bank numbers. If it is lost, they cannot be read. Never throw
  away `SALES_DNC_HMAC_KEY` either: old do-not-contact entries can only be matched with it.
- **Staging mail** goes to Mailpit, so that test mail reaches no real person. Install it with SUPABASE-SETUP.md
  **9.1, "Mailpit for staging mail"**. First check that ports 1025 and 8025 are free.
- **Production mail** uses real SMTP. The mail of `acevatech.com` is on **Namecheap Private Email**:
  `SMTP_HOST=mail.privateemail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER=<full email address>`,
  `SMTP_PASSWORD="<application password of that mailbox>"`. Port 587 with `SMTP_SECURE=false` is the other option.
  Third-party access may first need to be switched on in the Private Email settings. **Do not send `@acevatech.com`
  mail through another provider:** the domain's SPF record allows only Private Email and its DMARC policy is `reject`,
  so such mail can be refused. Check the mailbox's sending limits.

### 8.3 The folder for uploaded files

```bash
sudo mkdir -p /var/lib/aceva/files
sudo chown aceva-api:aceva-api /var/lib/aceva/files
sudo chmod 750 /var/lib/aceva/files
sudo usermod -aG aceva-api aceva
```

Sign out and in again. `id` must list `aceva-api`.

### 8.4 Migrations and demo data

1. Create the helper: SUPABASE-SETUP.md **7.5**, with `env_name=staging`.
2. Check the connection and the certificate: **7.6**. All three certificate tests must fail.
3. **Do the backup and rehearsal of 8.0, rule 5, first.**
4. `~/aceva-db.sh status`. It lists only the migrations that are not yet applied. Read the list, compare it with the
   rehearsal, then run `~/aceva-db.sh deploy` (**7.7**).
5. **No seed.** The database already has its people and logins.

---

## 9. Build

The `NEXT_PUBLIC_` values are fixed into the website when it is built. **Without them you get a demo site where any
password works.** Code with the deployment fixes of 2026-11-27 refuses such a build
(`NEXT_PUBLIC_API_MODE` must be `live`; never set `ALLOW_DEMO_BUILD` on the server). `main` as it was that day does not.

```bash
cd ~/Aceva-CRM
cat > frontend/.env.production <<'EOF'
NEXT_PUBLIC_API_MODE=live
NEXT_PUBLIC_API_URL=/api/v1
NEXT_PUBLIC_ENABLE_PHASE2=true
EOF
nice -n 10 npm run build
```

`nice` lets the other websites go first on the processor. If the build ends with `Killed`, memory ran out.

---

## 10. Start the services

`sudo nano /etc/systemd/system/aceva-api.service`:

```ini
[Unit]
Description=Aceva API
After=network-online.target redis-server.service clamav-daemon.service
Wants=network-online.target

[Service]
User=aceva-api
Group=aceva-api
WorkingDirectory=/home/aceva/Aceva-CRM/backend
EnvironmentFile=/etc/aceva/api.env
ExecStart=/opt/aceva-node24/bin/node dist/main.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=/var/lib/aceva/files

[Install]
WantedBy=multi-user.target
```

`sudo nano /etc/systemd/system/aceva-web.service`:

```ini
[Unit]
Description=Aceva website
After=network-online.target

[Service]
User=aceva-web
Group=aceva-web
WorkingDirectory=/home/aceva/Aceva-CRM/frontend
Environment=NODE_ENV=production
ExecStart=/opt/aceva-node24/bin/node /home/aceva/Aceva-CRM/frontend/node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3100
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=read-only

[Install]
WantedBy=multi-user.target
```

Run **one** API process only. Then:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now aceva-api aceva-web
sudo systemctl status aceva-api aceva-web --no-pager
journalctl -u aceva-api -n 50 --no-pager
curl -s http://127.0.0.1:4000/api/v1/health
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3100/login
```

Expect `"status":"ok"` and `200`. If the API stops at start, the log lists every wrong setting.

**Check this now, from your PC:**

```powershell
Test-NetConnection <vps-ip> -Port 4000
```

`TcpTestSucceeded` must be `False`. If it is `True`, run `sudo systemctl stop aceva-api` and fix the firewall first.

---

## 11. Nginx and HTTPS

**Done on 2026-11-27** for `flow.acevatech.com`, without the `add_header` lines (see below). `nginx -t` passed, certbot
installed a certificate that expires on 2027-02-25 and set up automatic renewal. `http` redirects to `https`, `/login`
gives 502 until the app runs, `/api/docs` gives 404, and the three other websites kept answering. Still to check: from
a network that is not on the team list, the address must give 403.

You add three new files. Nothing that exists is edited. If section 2 showed that the other sites live in
`/etc/nginx/conf.d/`, save the site file there as `aceva.conf` and skip the `ln -s` line.

One of the existing sites is Nginx's **default server**. Until your new file is loaded, the new address shows that
site. That is expected. Do not add `default_server` to Aceva's file. certbot is already installed, so do not install
it again.

`sudo nano /etc/nginx/snippets/aceva-team-only.conf` (staging: only these addresses get in):

```nginx
allow 127.0.0.1;
allow <vps-ip>;
allow <tester-ip>;
deny all;
```

For production, replace the whole content with one comment line: `# open to staff`.

`sudo nano /etc/nginx/snippets/aceva-proxy.conf`:

```nginx
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
```

**Security headers: check this first.** If the code you deploy sends its own (`securityHeaders` appears in both
`frontend/next.config.ts` and `backend/src/app.setup.ts`), **delete the four `add_header` lines** in the file below.
Otherwise each header is sent twice with different values, and the weaker `Referrer-Policy` from Nginx can win. The
address of a password reset link carries its token. If the code has no `securityHeaders`, keep the four lines.

`sudo nano /etc/nginx/sites-available/aceva`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name flow.acevatech.com;
    client_max_body_size 12m;      # uploads are up to 10 MB
    server_tokens off;

    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    # The API documentation has no sign-in. "~*" ignores capital letters, because the API does too.
    location ~* ^/api/docs { return 404; }

    # Live chat and notifications (WebSocket)
    location /socket.io/ {
        include snippets/aceva-team-only.conf;
        include snippets/aceva-proxy.conf;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 75s;
        proxy_pass http://127.0.0.1:4000;
    }

    location /api/ {
        include snippets/aceva-team-only.conf;
        include snippets/aceva-proxy.conf;
        proxy_pass http://127.0.0.1:4000;
    }

    location / {
        include snippets/aceva-team-only.conf;
        include snippets/aceva-proxy.conf;
        proxy_pass http://127.0.0.1:3100;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/aceva /etc/nginx/sites-enabled/aceva
sudo nginx -t && sudo systemctl reload nginx
```

**Open each of the other websites now.** If one broke: `sudo rm /etc/nginx/sites-enabled/aceva`, then
`sudo nginx -t && sudo systemctl reload nginx`.

Then the certificate. First check how the other sites get theirs (`sudo certbot certificates`). If they use certbot:

```bash
sudo certbot --nginx -d flow.acevatech.com
sudo certbot renew --dry-run
```

If certbot is missing, install it with `sudo apt install -y certbot python3-certbot-nginx`, but only after you know
that no other tool manages certificates on this server. Choose the redirect from HTTP to HTTPS.

If you use Cloudflare or another CDN in front, read SUPABASE-SETUP.md 9.1 ("Behind a CDN").

---

## 12. Prove it works

| # | Check | Expected |
|---|---|---|
| 1 | Every other website | Works as before |
| 2 | `https://<address>/api/v1/health` | `"status":"ok"` |
| 3 | `/api/docs` and `/api/Docs` | Both give 404 |
| 4 | The login page from a phone on mobile data | **403**. If it opens, stop and fix the team list |
| 5 | Port 4000 from outside | Closed |
| 6 | `sudo ss -ltnp` | 3100, 6379 and 3310 only on `127.0.0.1` (Redis may also show `::1`) |
| 7 | Time zone: SUPABASE-SETUP.md 9.4, with `sudo /opt/aceva-node24/bin/node` | Both lines say `UTC` |
| 8 | Sign in with an existing test login and 2FA (**only after check 4 passed**). Do not run `seed-passwords`. Test passwords must be long and not shared outside the team | Sign-in stays after a page reload |
| 9 | Two browsers, two people, one chat | The message appears without a reload |
| 10 | Send a file in chat | After the scan it can be opened |
| 11 | "Forgot password" | The mail arrives in Mailpit |
| 12 | `systemctl is-enabled aceva-api aceva-web redis-server clamav-daemon nginx` | All `enabled` |

Known faults make some screens show invented data or false "saved" messages, even in live mode (section 15). Report
anything new.

---

## 13. Backups

Follow SUPABASE-SETUP.md **section 10**, with these points:

- Back up **three things**: the database, the uploaded files, and the keys (`DATA_ENCRYPTION_KEY` **and**
  `SALES_DNC_HMAC_KEY`, both kept in the password manager).
- Keep a copy **away from this VPS**. A provider snapshot or weekly backup is extra, not a replacement, and restoring
  it also rolls back the other websites. Hostinger's weekly backup can be up to a week old, and on 2026-11-27 it was
  stored in Malaysia. The owner should know that before real data is on the server.
- Do a restore test on a separate machine, never on this server.

---

## 14. Update Aceva later

This takes Aceva offline for the length of the build. The other websites stay up. First check whether the new version
needs new settings: compare `backend/src/config/env.ts` with `/etc/aceva/api.env`.

```bash
~/bin/aceva-backup.sh
sudo systemctl stop aceva-web aceva-api
cd ~/Aceva-CRM
git fetch
git checkout <tag-or-commit>
git status
npm ci
npm run build:contracts
npm run db:generate -w backend
~/aceva-db.sh status
~/aceva-db.sh deploy
nice -n 10 npm run build
sudo systemctl start aceva-api aceva-web
curl -s http://127.0.0.1:4000/api/v1/health
```

Run the lines one at a time and stop at the first error. Rolling back after a migration needs a database restore
(SUPABASE-SETUP.md 11.2).

---

## 15. Before production

**The inspection of 2026-11-27 found the app not ready.** Do not put real data in until all of this is done.

Later that evening, fixes for several items below were written in the PC folder (sign-in security, billing reversals,
first-time production setup, identity in live mode). They were **not committed**, and their author reported that type
checks and lint pass but that **no unit or database tests had run**. Check each item again after the tests.

First-time setup of a **new** production database now has a command in that code, `npm run db:bootstrap -w backend`
(`docs/PRODUCTION-SETUP.md`). It refuses a database that already has employees, so it is not for the test database.

Code work:

- [ ] M16 is built and its security review fixes are in, but it is not committed. Browser tests, a click-through, a
      production build and a trial with real tool accounts are still open.
- [ ] Merge M10 to M12 (23 merge conflicts open).
- [ ] No way to create the first real Owner and Director. A bootstrap script is needed.
- [ ] Finance settings cannot be created on a new database.
- [ ] No screen or API can set the ledger account roles that payroll, invoices and payments need.
- [ ] The tax slab screen saves nothing to the server.
- [ ] In live mode, the demo list can replace a real person's name, role and menus, or leave real salespeople without
      their controls.
- [ ] Some screens report success without doing anything, and the Director's inbox shows invented commission.
- [ ] A build with no settings is an open demo. The production build must refuse it.
- [ ] Connect attendance and sales to performance **before the first production start**. Otherwise the first start
      creates scorecards that cannot be deleted.
- [ ] Fix the serious money faults, for example a reversed payment still counts as paid.
- [ ] Pass the full database tests, a production-mode start and the browser tests. Check by hand. Then commit and push.

Items for the owner and the accountant:

- [ ] Real tax slabs and payroll rules, chart of accounts, account roles, finance limits and opening balances.
- [ ] Names and company emails of the first Owner and Director.
- [ ] SMTP account. Supabase **Pro** in a separate production project. Apollo and MillionVerifier keys for M16.

Server decision:

- [ ] **A server of its own is recommended for production.** This one already serves live websites. Aceva holds pay,
      identity and bank data. On a shared
      server, a weakness in any other website puts it at risk. The old guide already forbids sharing one server between
      staging and production. If you share anyway, the owner should accept that risk in writing, every other site must
      run without root, and you must remove the staging services, settings and demo data first.
- [ ] Production gets **new** keys and passwords. Then follow SUPABASE-SETUP.md section 11.

**The site address is `https://flow.acevatech.com`.** If production moves to its own server, point the DNS record
there and remove the test install, its data and its demo logins first.

- [ ] `CORS_ORIGIN` and `APP_URL` are exactly that address.
- [ ] Staff email addresses stay on `@acevatech.com`: the code accepts no other domain. Using another one needs a code
      change.
- [ ] The sign-in page still shows `app.acevatech.com` in its footer
      (`frontend/src/features/auth/components/auth-frame.tsx`). Change it.
- [ ] The browser companion extension works only on `localhost`. Add the live addresses to
      `browser-extension/manifest.json` and test it before you give it to staff.

---

## 16. If something goes wrong

| What you see | Likely cause and fix |
|---|---|
| API does not start, log lists settings | Fix those lines in `/etc/aceva/api.env`, then `sudo systemctl restart aceva-api` |
| `EADDRINUSE` | The port is taken. `sudo ss -ltnp` shows by what |
| `502 Bad Gateway` | The service is down. `journalctl -u aceva-api -n 100` or `-u aceva-web` |
| `403 origin_not_allowed` on every save | `CORS_ORIGIN` does not match the address exactly |
| Sign-in works, then you are signed out at once | The page is not on HTTPS |
| Every authenticator code is refused | Server clock. Check `timedatectl` |
| Chat does not update live | The `/socket.io/` block, or `CORS_ORIGIN` |
| Files stay in "scanning" | ClamAV. Repeat the `PING` in section 6 |
| `413` on upload | `client_max_body_size` |
| Build ends with `Killed` | Memory. Check swap and what else is running |
| Demo data where real data should be | Check `frontend/.env.production`, build again. Some screens are a known fault (15) |
| Database connection or certificate errors | SUPABASE-SETUP.md section 13 |

**Never run on the server:** `npm test`, `db:reset`, `db:migrate:dev` or `prisma db push` (SUPABASE-SETUP.md 9.8).
