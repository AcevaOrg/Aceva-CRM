# Local setup

This works on Windows, macOS and Linux. The backend needs three services: **PostgreSQL 17** (the data), **Redis 7** (the
fast copy of every session) and **Mailpit** (catches the emails the app sends, so nothing reaches a real inbox).
Choose one way to run them:

- **Option A (recommended): Docker.** One command starts all three, already configured.
- **Option B: install them yourself**, if you cannot or do not want to use Docker.

Commands below are run from the **repository root** unless they say otherwise. They work in PowerShell, Git Bash and
macOS/Linux terminals; where PowerShell needs a different command it is shown too.

## Needed once (both options)

1. **Node.js 22 or newer** and **Git**.
2. Install the packages (frontend, backend and the shared contracts together): `npm install`
3. Create the backend settings file from the example. Never commit `backend/.env`.
   - Git Bash, macOS, Linux: `cp backend/.env.example backend/.env`
   - PowerShell: `Copy-Item backend/.env.example backend/.env`
4. Put a real encryption key in `backend/.env` instead of `DATA_ENCRYPTION_KEY=CHANGE_ME` (the API refuses to start
   without one). Create a key with:
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`

## Option A: with Docker

1. Install Docker Desktop (Windows, macOS) or Docker Engine with the Compose plugin (Linux).
2. Start the services: `docker compose up -d`
   - PostgreSQL 17 on `127.0.0.1:5432`: user `aceva_app`, databases `aceva_dev`, `aceva_test` and `aceva_shadow`
     (the extra two are created by `docker/postgres/init/01-create-databases.sql` the first time).
   - Redis 7 on `127.0.0.1:6379`, with a password.
   - Mailpit: SMTP on `127.0.0.1:1025`, inbox at http://127.0.0.1:8025
   - Every port listens on this computer only. The passwords in `docker-compose.yml` are local placeholders and are
     the same as in `backend/.env.example`, so the copied `.env` works as it is (apart from the encryption key).
   - In the container `aceva_app` is the database administrator. That is fine on your own computer; in production the
     app uses a limited user.
3. Create the tables and load the demo data:
   `npm run db:migrate` then `npm run db:seed`
4. Give the demo people a login (development only; it refuses to run in production). Choose a password of at least
   10 characters:
   - Git Bash, macOS, Linux: `DEMO_PASSWORD=choose-a-password npm run db:seed:passwords -w backend`
   - PowerShell: `$env:DEMO_PASSWORD = "choose-a-password"; npm run db:seed:passwords -w backend`
5. Run the API and the website (see "Everyday commands" below).

Stop the services with `docker compose down` (the data is kept). `docker compose down -v` also deletes the databases.

## Option B: without Docker

Install the three services with your operating system's normal installer or package manager, then make
`backend/.env` point at them.

1. **PostgreSQL 17.** As the PostgreSQL administrator, create a limited user and the three databases:
   ```sql
   CREATE USER aceva_app WITH PASSWORD 'choose-a-password';
   CREATE DATABASE aceva_dev OWNER aceva_app;
   CREATE DATABASE aceva_test OWNER aceva_app;
   CREATE DATABASE aceva_shadow OWNER aceva_app;
   ```
   Put the same password in `DATABASE_URL`, `SHADOW_DATABASE_URL` and `TEST_DATABASE_URL` in `backend/.env`.
   The test database's name must contain `test` (the tests refuse any other database).
2. **Redis 7** (or a Redis-compatible server), listening on this computer only. With a password, use
   `REDIS_URL=redis://:your-password@127.0.0.1:6379`; without one, `REDIS_URL=redis://127.0.0.1:6379`.
   Redis has no official Windows build: on Windows run it in WSL, or use a Redis-compatible Windows build.
   **Without Redis** (development only): set `REDIS=off` for the API. It then never connects to Redis (no retries, no
   connection warnings, one notice at start-up), and sessions are checked in PostgreSQL only, so signing in works. What
   stops: the live connection (Module 14 messages, typing, presence and live sign-out of open sockets are refused with
   `realtime_unavailable`; screens still load from the API when you open or reload them), and `/health/details` shows
   Redis as down. `REDIS_URL` must still be set to a valid address. The API refuses `REDIS=off` in production, and the
   automated tests that need Redis (`npm test`, the browser tests) still need a real one.
3. **Mailpit**: download it from its releases page and start `mailpit`. Its defaults (SMTP on port 1025, inbox at
   http://127.0.0.1:8025) match `backend/.env.example`.
4. Then follow steps 3 to 5 of Option A (migrate, seed, demo logins, run).

## Everyday commands (repository root)
| What | Command |
|---|---|
| Start the local services (Option A) | `docker compose up -d` |
| Create/update tables | `npm run db:migrate` |
| Load demo people | `npm run db:seed` |
| Give the demo people a login | set `DEMO_PASSWORD` (at least 10 characters), then `npm run db:seed:passwords -w backend`. Development only; refuses production |
| Rebuild your local database from scratch (deletes its data) | `npm run db:reset -w backend`, then `npm run db:seed` and the demo logins again |
| Type check, lint | `npm run typecheck`, `npm run lint` |
| Build the shared contracts (after pulling changes) | `npm run build -w @aceva/contracts`. Backend and frontend read `@aceva/contracts` from its git-ignored `dist` folder |
| Unit and database tests (use the approved disposable test database in `TEST_DATABASE_URL`, rebuilt each run; need PostgreSQL and Redis; see "Test database guard" below) | `npm test` |
| Browser tests (real backend and frontend on ports 4100 and 3100; need PostgreSQL, Redis and Mailpit) | once: `npx playwright install chromium`; then `npm run test:e2e` |
| Build everything | `npm run build` |
| Run the API | `npm run build -w backend` then `npm start -w backend` (http://localhost:4000/api/docs) |
| Run the website against the real API | in `frontend/.env.local`: `NEXT_PUBLIC_API_MODE=live`, `NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1` and `NEXT_PUBLIC_LIVE_MODULES=m1,m2,m3,m4,m5,m6,m7,m8,m9,m10,m11,m12,m13,m14,m15`, then `npm run dev -w aceva-digital-system-web`. Without these the website runs on in-browser demo data: nothing is shared between people and Messages opens no live connection. See "Local real-time development" below. `API_MODE=live` switches every module, Module 16 too; to switch only some, leave it `mock` and list them (leave a module out to keep it on demo data; Module 12's part flags are in "Module 12 setup") |
| Only the Module 4 database tests | `npm run build:contracts`, then `npm test -w backend -- m4-` |
| Only the Module 5 database tests | `npm run build:contracts`, then `npm test -w backend -- m5-` |
| Only the Module 6 database tests | `npm run build:contracts`, then `npm test -w backend -- m6-` |
| Only the Module 7, 8 or 9 database tests | `npm run build:contracts`, then `npm test -w backend -- m7-`, `m8-` or `m9-` |

Open the website at http://localhost:3000, not http://127.0.0.1:3000: the API accepts only the `localhost` address for the website.

**A database made before the final company structure** (it still has the separate CEO role, the Level 3 Director or
the "Department Head / Team Lead" role) is refused by `npm run db:seed` with a message saying so. Rebuild it once with
`npm run db:reset -w backend`, then run `npm run db:seed` and the demo logins again.

The database tests (`aceva_test`) switch off the background work (the outbox dispatcher and the summary schedule) for every
test file (`backend/test/global-setup.ts`, `switchOffBackgroundWork`), so no test finds background jobs or summary jobs
left in `aceva_test`.

**Test database guard.** The backend tests and the browser tests EMPTY AND REBUILD the database in `TEST_DATABASE_URL`
(the whole `public` schema). `backend/test/helpers/db-guard.ts` refuses that before anything is touched unless:
- the database name is **exactly** an approved disposable test database: `aceva_m15_test`, or a name listed in
  `ACEVA_APPROVED_TEST_DATABASES` (comma-separated; CI lists its throw-away `aceva_test` container);
- it is not `aceva_dev`, `aceva_shadow` or `aceva_realtime_dev` (always refused, even when listed);
- the host is this computer (`localhost`, `127.0.0.1`, `::1`), and the database is not chosen in the query string.
The reset checks a second time after connecting (`SELECT current_database()` must be the approved name). There is no
fallback: a database that is not approved stops the run. Create the disposable database once, as the PostgreSQL
superuser (the app user may not create databases):
`createdb -h 127.0.0.1 -p 5432 -U postgres -O aceva_app aceva_m15_test`, then point `TEST_DATABASE_URL` in
`backend/.env` at it. Optional: `TEST_REDIS_PREFIX=aceva:m15test:` keeps the run's Redis keys apart.

Browser downloads for the tests go to Playwright's default folder. To keep them on another drive, set
`PLAYWRIGHT_BROWSERS_PATH` to a folder of your choice before `npx playwright install chromium` and before the tests.
If your system drive is short of space, move npm's download cache in your user-level npm config
(`npm config set cache <folder> --location=user`), never in the repository.

## Local real-time development (Messages between two people)

To try Module 14 for real (two people chatting live), the website, the API, PostgreSQL, Redis and Mailpit must all run,
on a database with every migration. Use a database of its own, for example `aceva_realtime_dev`, so `aceva_dev`,
`aceva_test` and `aceva_shadow` are never touched (`aceva_test` is rebuilt by the tests).

1. **Database.** As the PostgreSQL administrator (the app user `aceva_app` may not create databases):
   `psql -U postgres -h localhost -c "CREATE DATABASE aceva_realtime_dev OWNER aceva_app;"`
2. **`backend/.env`** (from `backend/.env.example`; git-ignored, never committed). Point `DATABASE_URL` at the new
   database; keep `SHADOW_DATABASE_URL` and `TEST_DATABASE_URL` as they are. The other values that matter here:
   `PORT=4000`, `CORS_ORIGIN=http://localhost:3000` and `APP_URL=http://localhost:3000` (the API and the live
   connection accept only this origin), `REDIS_URL` with your Redis password, `DATA_ENCRYPTION_KEY` (a random key, see
   "Needed once"), `SMTP_HOST=127.0.0.1` and `SMTP_PORT=1025` (Mailpit), `FILE_STORAGE_ROOT`. Optional: `CLAMD_HOST` /
   `CLAMD_PORT` (without a running ClamAV, shared files stay "Scanning..." and cannot be opened; messages work). There
   are no other secrets: sessions are random tokens kept in PostgreSQL and Redis.
3. **Tables and demo people** (all three use `DATABASE_URL` from `backend/.env`):
   `npm run db:migrate`, then `npm run db:seed`, then the demo logins (`DEMO_PASSWORD`, at least 10 characters, set in
   your shell or in `backend/.env`): `npm run db:seed:passwords -w backend`. Never `db:reset` a database you want to keep.
4. **`frontend/.env.local`** (git-ignored; only public values, everything `NEXT_PUBLIC_` is visible in the browser):
   ```
   NEXT_PUBLIC_API_MODE=live
   NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1
   NEXT_PUBLIC_LIVE_MODULES=m1,m2,m3,m4,m5,m6,m7,m8,m9,m12,m13,m14
   ```
   The API address must be absolute: a relative `/api/v1` would send the live connection to the website's own server,
   which has none. Restart `npm run dev` after changing this file (the values are built into the page).
5. **Start**, each in its own terminal: Redis and Mailpit (already running if you use Docker or the services above);
   the API: `npm run build -w backend`, then `npm start -w backend` (check http://localhost:4000/api/v1/health); the
   website: `npm run dev -w aceva-digital-system-web`.
6. **Open http://localhost:3000** (not http://127.0.0.1:3000: the live connection is refused from any other origin).
   Sign in as two people in two separate browser profiles or a normal and a private window (the session is one
   cookie per browser profile), for example ACV-0006 Fahad Khan and ACV-0007 Mariam Shah (developers: no authenticator
   needed), with the demo password. Open the same conversation on both: messages appear on the other screen at once.

## Signing in to the demo
Everyone in the demo roster signs in with their Emp-ID (for example `ACV-0009`) and the `DEMO_PASSWORD` you chose. The
CEO / Founder / Owner, the Director, the CTO and the Finance person are asked to set up an authenticator app (Google or
Microsoft Authenticator) on first login: scan the QR code on screen, then enter the 6-digit code.

The company structure is final: **ACV-0001** Hamza Qureshi is the CEO / Founder / Owner (Level 1; sees everything,
approves nothing except the Director's own leave and attendance corrections), **ACV-0003** Bilal Ahmed is the Director
(Level 2; the only approver and the org administrator, also HR and sales-manager duty), **ACV-0004** Omar Farooq is the
CTO (Level 3), Sales and the Finance person (ACV-0010 Sana Malik) are Level 4 under the Director, and the developers and
SQA are Level 5 under the CTO. There is no separate CEO role and no separate HR officer; the automated tests add a
test-only HR officer to the test database only.

## Module 4 (activity tracking) settings

Three optional lines in `backend/.env` (all have safe defaults; see `backend/.env.example`):

| Variable | Default | What it does |
|---|---|---|
| `GEOIP_RANGES` | empty (every city "unknown") | The approximate city of an internet address, from a **local** list: `range/prefix=City; ...`. No outside service is ever called. To see a city when you sign in on this computer, use `GEOIP_RANGES=127.0.0.0/8=Karachi` (it also covers the IPv6 loopback `::1`). Restart the API after changing it |
| `OUTBOX_DISPATCH_INTERVAL_MS` | `5000` | How often events are turned into activity records, alerts and alert emails. `0` switches it off (the tests do this) |
| `ACTIVITY_SUMMARY_SCHEDULE` | `on` | Builds the nightly activity summaries at 00:15 Pakistan time and catches up the last 7 days after the API was off |
| `ACTIVITY_ONLY_WHEN_CHECKED_IN` | `on` | Employee activity (screens, tabs, programs, "still here" signals, ordinary actions) is recorded only between check-in and check-out. Sign-ins, refused attempts, salary views, exports and security changes are always recorded. `off` records whenever the person is signed in. See `docs/ACTIVITY-ONLY-WHEN-CHECKED-IN.md` |

Alert emails go to the Director's and the CTO's official addresses through the normal mailer, so locally they arrive in
Mailpit (http://127.0.0.1:8025). If Mailpit is not running, the alert is still stored and shown; the email is retried. SMTP
sends time out after about 10 to 15 seconds (connection 10 s, greeting 10 s, socket 15 s); a mail server that does not
answer is given up on and the email is retried after 10 s, 30 s, 2 min and so on, without holding up logins or alerts.

The alert thresholds and the "outside working hours" window are the `alert-rules` section of the `system_settings` table.
Since Module 12 the Director changes them on the screen (Settings, Alert rules; a reason is required and the change is audited).
Without a saved row the defaults apply (outside hours 20:00 to 07:00 Pakistan time, large export 500 rows, 5 salary records an
hour, 3 finance attempts in 15 minutes). `docs/M4-ACCEPTANCE.md` shows how to change them with SQL for a check by hand without
the screen.

The database sessions must run in UTC. The API sets this itself on every database connection, so a PostgreSQL in another
time zone (for example Pakistan time, `Asia/Karachi`) works without changes. `SHOW timezone;` in `psql` shows the
server's own setting, which the API does not use.

## Module 5 (tasks, size and deadline) setup

No new environment variables. Module 5 uses the settings above (`FILE_STORAGE_ROOT`, `OUTBOX_DISPATCH_INTERVAL_MS`).

1. After pulling the changes, from the repository root:
   - `npm run build:contracts` (the shared task and approval shapes)
   - `npm run db:migrate` (applies `20261116100000_m5_tasks`: the task tables and the size table, and `20261117100000_m5_task_indexes`: six indexes for the task lists and the "tasks touched" count)
   - `npm run db:seed` (demo projects and holidays; a holiday is a placeholder until the Director edits the calendar)
2. Show the tasks on the website against the real API: in `frontend/.env.local` set
   `NEXT_PUBLIC_LIVE_MODULES=m1,m2,m3,m4,m5` (and `NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1`), then restart the
   website's dev server. The `m5` flag switches the tasks screens and the approvals inbox; without it they show demo data.
3. Reminders and repeating tasks run inside the API. They need the API running with `OUTBOX_DISPATCH_INTERVAL_MS` above 0
   (the default 5000). With 0 they are switched off. The job runner checks its jobs every 30 seconds, so a reminder can
   be up to half a minute late. Mails from the reminders and the other task events arrive in Mailpit
   (http://127.0.0.1:8025).
4. Task files (PDF, PNG, JPEG, .docx, 10 MB) are kept in the same private folder as the employee documents,
   `FILE_STORAGE_ROOT`. Nothing is kept in the repository.
5. The Module 5 database tests (they use `aceva_test`, so run them only when no other test run is going): `npm run build:contracts`, then `npm test -w backend -- m5-`.
   If a clock-moving test fails only late in the evening, check it first: a test that moves the fake clock by a fixed number
   of hours can cross midnight in Pakistan time (after 23:00 Pakistan time), which changes the day it expects.

## Module 6 (performance and results) setup

No new environment variables. Module 6 uses `OUTBOX_DISPATCH_INTERVAL_MS` (the monthly job and the mails) and `APP_URL`
(the links in the mails). Nothing is needed in `backend/.env`.

1. After pulling the changes, from the repository root:
   - `npm run build:contracts` (the shared performance shapes)
   - `npm run db:migrate` (applies `20261118100000_m6_performance`: the scorecard, dispute and weights tables, and the
     starting weight versions, and `20261118110000_m6_recompute_numbers`: the scorecard trigger now also requires the new
     numbers after a decided dispute to equal the result recorded on that dispute. It also applies the Module 5
     migrations if they are still pending)
   - `npm run db:seed` (the demo roster; nothing else is needed for Module 6)
2. Show the performance screens on the website against the real API: in `frontend/.env.local` set
   `NEXT_PUBLIC_LIVE_MODULES=m1,m2,m3,m4,m5,m6` (and `NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1`), then restart the
   website's dev server. `m6` switches the performance screens and the score weights in Settings. Module 6 needs Modules 1
   to 3 and Module 5 live as well (the approvals inbox is live when `m5` or `m6` is in the list). Setting
   `NEXT_PUBLIC_API_MODE=live` switches every module at once. Without `m6` the screens show demo data. `m5` without `m6`
   is supported: the scorecards and disputes in the approvals inbox stay on the demo data (the real October drafts the API
   creates at start-up do not appear in the inbox until `m6` is switched on). `m6` without `m5` leaves the task items
   of the inbox on demo data.
3. The monthly scorecard job runs inside the API, like the task reminders. It needs the API running with
   `OUTBOX_DISPATCH_INTERVAL_MS` above 0 (the default 5000). On the first start after this module is deployed, the month
   that just closed is made at once: drafts for everyone except the Owner, a digest mail to the CTO and the Director (in
   Mailpit, http://127.0.0.1:8025), and the Director's own scorecard released. Reviewers also get a "drafts are waiting"
   mail, which links to the approvals inbox.
4. To run the **current** month by hand (for a check), use SQL in `psql` or any database tool:
   `UPDATE scheduled_jobs SET run_at = now() WHERE dedupe_key = 'scorecard.monthly:2026-11';`
   The job runs within 30 seconds. A month that has not started is refused. The run uses up that month's one job: it is
   marked `succeeded` and never runs again, so no job runs for that month on the 1st. Anyone who joins, or whose task is
   approved, after the hand-run gets no scorecard for that month. Use it for a check only.
   **This cannot be undone.** Scorecards are never deleted, so after a hand-run of the current month the only way back to
   a clean state is a rebuilt database: `npm run db:reset -w backend`, then `npm run db:seed`, then the demo logins again
   (`npm run db:seed:passwords -w backend`).
5. The Module 6 database tests (they use `aceva_test`, so run them only when no other test run is going):
   `npm run build:contracts`, then `npm test -w backend -- m6-`.
   The Node warning "Calling client.query() when the client is already executing a query" in the test output comes from
   Prisma's PostgreSQL adapter. It also appears in the Module 1 to 5 tests and is harmless.

## Cycle 3 migrations (notifications, Module 13 billing, Module 14 messaging)

The order on a new or a main-built database is: Modules 1 to 3, M4, M5, `20261118090000_cycle3_foundation`, M6,
M7 to M9 (`20261119090000` to `20261119090500`), `20261119110000_m13_billing`, `20261120090000_m14_messaging`.
`npm run db:migrate` applies whatever is pending, also a migration older than ones already applied. The last ones are the
Module 14 parts below, the Module 15 and 16 migrations (up to `20261212090000_m16_integrations`) and then the seven of
Modules 10 to 12 (`20261218090000` to `20261218130000`, see "Module 10 setup" and "Module 12 setup").
The later Module 14 parts add, in this order: `20261123090000_m14_announcements`, `20261123100000_m14_meetings`,
`20261123110000_m14_files`, `20261123120000_m14_links` and `20261124090000_m14_file_safety`. All are additive: new
types, tables, indexes, constraints, functions and triggers, plus two new nullable columns on tables of the same module
(`conversations.project_id`, `comms_files.discarded_at`), whose new CHECKs every existing row already satisfies.

**Backup and rollback (production).** Prisma has no "down" migrations, so the supported way back is the backup:
1. Before `npx prisma migrate deploy`, take a full backup of the database (`pg_dump -Fc -f before-m14.dump <db>`) and
   keep it until the release is accepted.
2. If a migration fails part-way, `npx prisma migrate status` shows it as failed and later ones do not run. Restore the
   backup (simplest), or remove by hand what the failed migration had created and run
   `npx prisma migrate resolve --rolled-back <name>` before deploying again.
3. To undo the Module 14 parts after they applied, restore the backup taken in step 1. Nothing in other modules' tables
   is changed by them, but anything written to the new tables (announcements, meetings, files, links) after the
   deployment is lost with the restore, and the shared files of those days stay in `FILE_STORAGE_ROOT` without records.
   Deleting rows from `_prisma_migrations` or dropping objects by hand is not a supported rollback.
4. Never run these steps against a database you cannot restore (locally: aceva_test is rebuilt by the tests; aceva_dev
   is rebuilt with `npm run db:reset -w backend`).

- `20261118090000_cycle3_foundation` keeps its original name (it needs only the employees and the event outbox).
- The billing migration was first named `20261119090000_m13_billing`. After Modules 7 to 9 moved to `20261119090000`,
  that name would run before the Module 9 tables it changes (invoices, payments, parties), so it is now
  `20261119110000_m13_billing`. Its SQL is unchanged (checksum `490c44fc923b...`). **Only** a database that already
  applied the old name needs one step before `npm run db:migrate`, which records the same migration under its new name
  without running it again:
  `npx prisma migrate resolve --applied 20261119110000_m13_billing` (in `backend/`, with `DATABASE_URL` set to that
  database). The old name stays in its history as an applied migration and is harmless.
- A database built from the Cycle 3 branch before Modules 4 to 6 were merged also has the old Module 7 to 9 names
  (`20261112190000_...` to `20261117090000_...`). Main renamed those and moved the holidays table from Module 7 into
  Module 5, so `20261116100000_m5_tasks` fails there with "relation holidays already exists". The step above does not fix
  that; such a database has to be upgraded by hand or rebuilt (`npm run db:reset -w backend`).

## Module 14 file scanning (ClamAV)

Every file shared in Module 14 (messages and meetings) is checked by ClamAV before anyone can open it. The backend talks
to the ClamAV daemon (`clamd`) over TCP with its standard `INSTREAM` command: `CLAMD_HOST` (default `127.0.0.1`),
`CLAMD_PORT` (default `3310`), `CLAMD_TIMEOUT_MS` (default `60000`). No npm package is involved.

- **Fail closed.** Every upload is checked in memory before it is stored. A file with malware is blocked for good: its
  bytes are never written, the record and the finding stay, audited. While clamd cannot be reached, the upload is kept
  but stays "Scanning..." and can never be downloaded until a check says clean.
- **Retries and recovery.** The scan job (`comms.file.scan`) tries again after 1 minute, then follows the job runner's
  limit of **five attempts** (back-offs of 1 minute, 5 minutes, 30 minutes and 2 hours, about 2.6 hours in all); after
  the fifth failure the job is marked failed. A sweep that runs every 15 minutes on each server
  (`CommsFileMaintenance`, only with background workers on) arms the job again, at most once every **6 hours** per file,
  for as long as the file is still unchecked. So a long outage never leaves a file forgotten, and the file stays closed
  the whole time.
- **Files never sent.** A file uploaded to a conversation but not sent within **24 hours** is discarded by the same
  sweep: its record is marked (never deleted) and then its bytes are removed. A file attached to a message, and a meeting
  file, is never touched; a send racing the discard is decided by the database (one of them wins, the other changes
  nothing).
- **Upload limit.** 10 uploads a minute and 60 an hour per person (`429 rate_limited` with `retryAfterSec`), like the
  limit of 30 messages a minute.
- **Memory.** clamd keeps its signatures in memory (about 1 GB). Start it when you work on or test file sharing.
- **With Docker:** `docker compose --profile scanner up -d clamav` (image `clamav/clamav:1.5.5`, the official Cisco Talos
  image). It uses the image's own healthcheck (`clamdcheck.sh`: clamd must answer PING on 3310) with the image's 6-minute
  start period, because the first start downloads the signatures; `docker compose ps` shows `healthy` once it answers.
  The backend does not need to wait for it: until clamd answers, uploads stay unopenable and are checked again (fail
  closed). **Not runtime-tested here** (Docker is not installed on the development machine); the image tag and the
  healthcheck were checked against Docker Hub and the image's Dockerfile.
- **Without Docker (Windows):** download the official portable `clamav-<version>.win.x64.zip` from clamav.net (check its
  `.sig` against the Talos key), unzip it, then with a `freshclam.conf` (`DatabaseDirectory <folder>`,
  `DatabaseMirror database.clamav.net`) run `freshclam.exe --config-file=freshclam.conf` once, and with a `clamd.conf`
  (`DatabaseDirectory <folder>`, `TCPSocket 3310`, `TCPAddr 127.0.0.1`) run `clamd.exe --config-file=clamd.conf --foreground`.
- **Tests.** `backend/test/m14-clamav.test.ts` and the Playwright file tests in `e2e/m14-collab.spec.ts` and
  `e2e/m14-review.spec.ts` need clamd running (like PostgreSQL and Redis). They use the harmless EICAR test sample,
  assembled at run time so no source file contains it. The scanner-outage test in `e2e/m14-review.spec.ts` stops and
  starts clamd itself: set `CLAMD_EXE` (path to `clamd.exe`) and `CLAMD_CONF` (its `clamd.conf`) when running it. The
  other backend file tests use a controllable stand-in scanner.

## Module 16 (sales tools) setup

Apply `20261212090000_m16_integrations` with `npm run db:migrate` (it only adds). No new environment variables:
saved keys and mailbox passwords are encrypted with `DATA_ENCRYPTION_KEY`, and unsubscribes reported by Apollo need
`SALES_DNC_HMAC_KEY`. Losing or changing `DATA_ENCRYPTION_KEY` means every tool key and mailbox password has to be
entered again. For the screens add `m16` (with `m15`) to `NEXT_PUBLIC_LIVE_MODULES`. The API server needs outgoing
HTTPS to `api.apollo.io` and `api.millionverifier.com`, and port 993 to the mail servers. Connecting the tools and the
hand check: `docs/M16-ACCEPTANCE.md`.

## HTTPS (production requirement)

Plan section 19 asks for HTTPS. Locally everything runs over plain HTTP on 127.0.0.1 (no certificates are set up in this
repository). In production the website, the API and the live connection (`/socket.io`) must be served over HTTPS only,
by the hosting or a reverse proxy in front of the servers; the session cookie is only safe there. This is a deployment
step, not something the code switches on.

## Module 10 setup (financial statements and reports)

No new environment variables. Every command below is a PowerShell command, run from the project folder (they also work in
Git Bash). The order is: **migrate, seed, build, start the API, start the website.** PostgreSQL and Redis must be running;
Mailpit is only needed to read alert emails (for example the large-export alert). Amounts everywhere in Module 10 are **PKR**; USD is only an optional display switch.

1. **Contracts, then the migrations.** `npm run build:contracts`, then `npm run db:migrate -w backend`. It applies every
   migration that is not applied yet, in this order, among them the two of this module:
   - `20261218090000_m10_m12_permissions`: data only, two new permission keys for Modules 11 and 12 (`audit.export`, `backup.manage`).
     Module 10 itself adds no permission key: it uses `statements.view` (Owner, Director, Finance), `statements.export` (Owner,
     Director) and `finance.close_approve` (the Director, who alone marks a statement final).
   - `20261218100000_m10_statements`: the **statement role** of every account (`ledger_accounts.statement_role`, with the database
     checks that it fits the account's group, that a bank account is cash, that other comprehensive income is on equity accounts
     only, and the lock that stops a role changing once the account has posted lines in a closed month); the two insert-only tables
     `statement_snapshots` (the month-close snapshots) and `statement_finals` (statements marked final); and an index on posted
     entries. It fills the role of the accounts that already exist (bank accounts become cash, receivables, payables, loans and so on
     by the same rules the development chart uses) and clears an "other comprehensive income" flag that sits on a non-equity account
     (an audit row records each one). An account the rules cannot name (for example a fixed asset) stays **"Role not set"**: the accountant
     sets it on the Accounts screen (see `docs/M10-ACCEPTANCE.md`, "Accountant sign-off").
2. **Load the data.** `npm run db:seed -w backend` (safe to run again; nothing is added twice). It loads the demo people and
   settings, the development chart of accounts (every account with its statement role) and then the **demo books**:
   - What the demo books are: 37 journal entries, 9 invoices, 3 vendor bills and 7 payments for three clients and two projects,
     from 30 June 2026 to the current month, all prepared by Finance (ACV-0010) and approved by the Director (ACV-0003), plus ONE entry
     waiting for the Director ("Annual software licence renewal", PKR 240,000). **No month is closed**, so July to October can be
     closed through the screens. Year to date (1 July 2026 to late November 2026): revenue PKR 5,850,000, expenses 4,160,000,
     profit 1,690,000, cash in the bank 3,520,000, receivables 2,800,000, total assets 6,320,000. The full figures are in the
     header of `backend/prisma/seed-demo-finance.ts` and in "How to check Module 10 by hand" (`docs/M10-ACCEPTANCE.md`).
   - To load only the people and settings, set `SEED_DEMO_FINANCE=0` first: `$env:SEED_DEMO_FINANCE = "0"; npm run db:seed -w backend`.
   - The demo books are never loaded when `NODE_ENV=production` and never into the test database. The only way to remove them
     again is to rebuild the database: `npm run db:reset -w backend`, then `npm run db:seed -w backend` and the demo logins.
   - The seed refuses (with a message, writing nothing) if Finance (ACV-0010), the Director (ACV-0003), the finance settings or an
     account's role is missing, or if a month it still has to write into is closed. The current-month entries follow the day you load
     it (it needs 1 November 2026 or later); the figures in the hand check assume the books were loaded in the second half of
     November 2026.
   - Give the demo people a login if you have not yet: `$env:DEMO_PASSWORD = "choose-a-password"; npm run db:seed:passwords -w backend`
     (at least 10 characters; earlier checks used `Aceva12345`).
3. **Build and start the API.** `npm run build -w backend`, then `npm start -w backend` (http://localhost:4000/api/docs). Keep
   `OUTBOX_DISPATCH_INTERVAL_MS` above 0 (the default 5000): the month-close snapshot is taken by a background consumer a few
   seconds after the Director approves a close, and the repair job `statements.snapshot_backfill` starts with the API. With 0
   both are off (the tests do this).
4. **Show the statements on the website against the real API.** In `frontend/.env.local` set
   `NEXT_PUBLIC_LIVE_MODULES=m1,m2,m9,m10` and `NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1` (or `NEXT_PUBLIC_API_MODE=live`
   for every module at once), then start the website: `npm run dev -w aceva-digital-system-web`, and open http://localhost:3000
   (type `localhost`, not `127.0.0.1`). Restart the website after changing the file. **`m10` needs `m1`, `m2` and `m9` live too**:
   the accounts and entries in the statements are the real ones. If `m10` is on a mock ledger the books look empty. Without
   `m10` the screens show demo data and the buttons only pretend.
5. **The Module 10 database tests** (they use the approved disposable test database in `TEST_DATABASE_URL`, see "Test database
   guard" above; it is rebuilt for every run, so run them only when no other test run is going): `npm run build:contracts`, then `npm test -w backend -- m10-` (10 files: `m10-golden`, `m10-figures`,
   `m10-mapping`, `m10-migration`, `m10-tables`, `m10-read-status`, `m10-snapshots`, `m10-final-export`, `m10-access`, `m10-handcheck`). The demo
   data has its own test: `npm test -w backend -- demo-seed`. The shared export tests: `npm test -w backend -- shared-exports`.
   Without a database, the Module 10 rules only: from `backend/`, `npx vitest run src/statements`.

**For the accountant, before go-live.** Every account needs a statement role, and the roles must be confirmed (a wrong role
keeps the built-in checks green). The Accounts screen shows a "Role not set" badge and a warning for each account without one.
The checklist is in `docs/M10-ACCEPTANCE.md`, "Accountant sign-off".

**Deployment note (production, Cycle 5).** The statements' insert-only tables are protected by database triggers, which the
table's owner can switch off. The migrations and the running API must therefore use **two different database users**: an owner
role for `db:migrate`, and a runtime role with only SELECT and INSERT on `statement_snapshots` and `statement_finals` (and no
ownership). `backend/.env.example` and the Docker setup use one user (`aceva_app`, the administrator) for both, which is fine on your own
computer and not for production. See `docs/M10-ACCEPTANCE.md`, "Known limits and deployment notes".

## Module 11 setup (spreadsheet and analysis graphs)

No new environment variables, no new permission keys, no events and no scheduled jobs. Every command below is a PowerShell command, run
from the project folder (they also work in Git Bash). The order is: **migrate, seed, build, start the API, start the website.**
PostgreSQL and Redis must be running; Mailpit is only needed to read the large-export alert email. Amounts everywhere in Module 11 are
**PKR**; USD is only an optional display switch on the graphs (and an optional column pair that the website never asks for in the export).

1. **Contracts, then the migration.** `npm run build:contracts`, then `npm run db:migrate -w backend`. It applies every migration that
   is not applied yet, in order. Module 11 adds one:
   - `20261218110000_m11_spreadsheet`: the table `sheet_views` (saved views; checks on the name and the size of the definition, one name
     per person), the column `journal_entries.corrects_id` (a corrected copy points at the posted entry it replaces) with its check, a
     unique index (one live corrected copy per original), the trigger that refuses to post a corrected copy before the reversal of its
     original has posted, and two small indexes (entries by project, lines by employee). It is additive: no existing row changes.
   Module 11 also reads what Module 10 added (the statement role of each account, one index on posted entries), so apply them in order;
   the one command does.
2. **Load the data.** `npm run db:seed -w backend` (safe to run again; nothing is added twice). Module 11 uses the same **demo books** as
   Module 10: 37 journal entries, 9 invoices, 3 vendor bills and 7 payments for three clients and two projects (`DEMO-WEB`, `DEMO-APP`),
   from 30 June 2026 to the current month, all prepared by Finance (ACV-0010) and approved by the Director (ACV-0003), plus ONE entry
   waiting for the Director ("Annual software licence renewal", PKR 240,000). Nothing is closed. Year to date (1 July 2026 to late
   November 2026): revenue PKR 5,850,000, expenses 4,160,000, profit 1,690,000, cash in the bank 3,520,000, receivables 2,800,000. The
   full figures are in the header of `backend/prisma/seed-demo-finance.ts`, in "Module 10 setup" above and in "How to check Module 11 by
   hand" (`docs/M11-ACCEPTANCE.md`). `SEED_DEMO_FINANCE=0` skips them; they are never loaded in production nor into the test
   database; the only way to remove them is `npm run db:reset -w backend`, then the seed and the demo logins again. Give the demo people a
   login if you have not yet: `$env:DEMO_PASSWORD = "choose-a-password"; npm run db:seed:passwords -w backend`.
3. **Build and start the API.** `npm run build -w backend`, then `npm start -w backend` (http://localhost:4000/api/docs, tags
   `spreadsheet` and `insights`). Nothing in Module 11 runs in the background, so `OUTBOX_DISPATCH_INTERVAL_MS` does not matter for it.
4. **Show the spreadsheet and the graphs against the real API.** In `frontend/.env.local` set
   `NEXT_PUBLIC_LIVE_MODULES=m1,m2,m9,m11` and `NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1` (add `m10` to the list to see the
   statements next to the graphs, `m1,m2,m9,m10,m11`; `NEXT_PUBLIC_API_MODE=live` switches every module at once), then restart the
   website: `npm run dev -w aceva-digital-system-web`, and open http://localhost:3000 (type `localhost`, not `127.0.0.1`). **`m11` needs
   `m1`, `m2` and `m9` live too**: the rows, the entry links, the correcting drafts and the approvals inbox are the real ones. The Home
   dashboard's finance cards and its six-month graph follow `m11` as well. Without `m11` the Spreadsheet and Insights screens show demo
   data computed in the browser and their buttons only pretend (the import, correction and export write nothing).
5. **The import template.** Finance saves the sheet as **CSV (UTF-8)** (Excel: File, Save As, "CSV UTF-8"). The first row names the
   columns (any order, any case; `project` is optional):

   ```
   ref,date,account,description,debit,credit,project
   ```

   The Import screen has a "Download the template" button that gives this header and one two-line entry dated today. **The sample
   file of the hand check** (save these 11 lines as `sample-import.csv`, plain text, UTF-8; replace the days by days of the current month if
   you are not in November 2026) has five entries on the demo books, two good and three with a deliberate mistake:

   ```
   ref,date,account,description,debit,credit,project
   A1,2026-11-19,5300,Internet top-up,15000.00,,
   A1,2026-11-19,1100,Internet top-up,,15000.00,
   A2,2026-11-19,5200,Ads for the portal launch,42000.00,,DEMO-WEB
   A2,2026-11-19,2100,Ads for the portal launch,,40000.00,DEMO-WEB
   A3,2026-11-19,5999,Team dinner,8000.00,,
   A3,2026-11-19,1100,Team dinner,,8000.00,
   A4,2026-11-19,5200,Printer paper,"1,250.00",,
   A4,2026-11-19,1100,Printer paper,,1250.00,
   A5,2026-11-19,5300,Internet top-up,15000.00,,
   A5,2026-11-19,1100,Internet top-up,,15000.00,
   ```

   The preview of this file says "10 rows · 4 good rows in 2 of 5 entries · 6 rows need fixing": A1 and A4 are ready (the quoted
   `"1,250.00"` is accepted); A2 does not balance (debits 42,000.00, credits 40,000.00, on both rows); A3 has an unknown account 5999 on
   row 6 and "Another line of this entry has an error" on row 7; A5 is "Same as entry A1 in this file (rows 2 to 3)". The demo books hold
   no entry of the same day and total as A1 or A4, so those two are not duplicates of anything already saved.

   Rules: `ref` groups lines into one entry; `date` is `YYYY-MM-DD`; `account` and `project` are codes, not names (the codes are on the
   Accounts and Projects screens: `5300` Software and subscriptions, `1100` Bank, `5200` Office expenses, `2100` Accounts payable); one of
   `debit` and `credit` is more than zero on every line; a thousands comma needs quotes; everything is PKR; at most 5,000 rows and 2 MB; every
   entry must balance and fall in an open month. The preview lists every problem by row number before anything is saved. Good entries are
   saved as **drafts**; nothing is posted. Excel files (.xlsx, .xls) are refused with "This looks like an Excel file. Save it as CSV
   (UTF-8) first".
6. **The Module 11 tests.** The database tests use the approved disposable test database in `TEST_DATABASE_URL` (see "Test database
   guard" above), rebuilt for every run, so run them only when no other test run is going:
   - Database tests (12 files: `m11-schema`, `m11-migration`, `m11-rows`, `m11-views`, `m11-export`, `m11-correction`, `m11-import`,
     `m11-insights`, `m11-insights-demo`, `m11-access`, `m11-payroll-hidden`, `m11-handcheck`): `npm run build:contracts`, then
     `npm test -w backend -- m11-`. The import file commits a generated 5,000-row file (about 15 seconds here). `m11-handcheck` follows
     the whole hand check on the demo books and reads the sample file above out of this document, so a wrong sample line fails it.
   - Rule tests without a database (the pure rules of the spreadsheet, the import and the graphs): from `backend/`, `npx vitest run src/analysis`.
   - The shared contracts and the money math: `npm test -w @aceva/contracts`.
   - For the check by hand see `docs/M11-ACCEPTANCE.md`; the browser test is `e2e/m11-live.spec.ts`.

**Deployment note.** The import commit of a 5,000-row file took 13 to 17 seconds on the development computer: the reverse proxy in front
of the API must allow a request of at least 60 seconds and a body of at least 2 MB (and a little more for the multipart wrapper).

## Module 12 setup

Module 12 (audit log, backups, notifications, settings and home dashboards). Every command below is a PowerShell command, run
from the project folder (they also work in Git Bash unless a step says otherwise). The order is: **migrate, seed, (optional)
set up backups, build, start the API, start the website.** PostgreSQL and Redis must be running; Mailpit is needed to read the
emails. The checks by hand are in `docs/M12-ACCEPTANCE.md`.

### 1. Contracts and migrations

`npm run build:contracts`, then `npm run db:migrate -w backend`. It applies every migration not applied yet, in order. Module 12
adds four (all additive: no existing row changes). A database that ran Module 10 to 12 migrations under other names (a computer
that was used for the separate Module 10 to 12 branch) cannot take these: rebuild it with `npm run db:reset -w backend`.

| Migration | What it adds |
|---|---|
| `20261218120000_m12_audit_chain` | `audit_chain` (one fingerprint per audit row, each linked to the one before) and `audit_integrity_checks`; both insert-only. It reads and writes no audit row: the running API links the existing rows afterwards |
| `20261218120100_m12_notification_rules` | **No new table.** Guards on the notification core's `notifications` table (only "read at" can change, once; no row is deleted and the table is not truncated) and an index of the unread notices. The preferences and email rows are the core's (`notification_preferences`, `notification_deliveries`) |
| `20261218120200_m12_backups` | `backup_runs` and `backup_restore_tests` (a finished run and a restore record are never changed) |
| `20261218130000_m12_backup_offsite` | `backup_offsite_copies`, the record of every off-site copy and removal (insert-only; no existing row changes) |

The two permission keys of Module 12 (`audit.export`, `backup.manage`) are in `20261218090000_m10_m12_permissions`
(see "Module 10 setup").

### 2. Demo data

`npm run db:seed -w backend` (safe to run again; nothing is added twice). With the demo people, settings and the demo books of
Module 10, it loads the Module 12 demo rows (`backend/prisma/seed-demo-system.ts`; its header lists every row). On the first run
it prints "Demo notices and backups: 12 bell notices added, 0 already there; 8 made-up backup runs and 1 restore test added.";
on a later run "Demo notices and backups: 0 bell notices added, 12 already there; demo backup rows already there." The rows:

- **12 bell notices**, 3 each (2 unread, 1 read) for the Director, Finance, the CTO and the developer ACV-0006. Nobody else
  gets one. Only the Director's "Journal entry JE-... needs your approval" has a real record behind it (the waiting licence
  entry); the other 11 end with "Sample notice (demo data)" and the screen they open can be empty. No notice holds an amount. If
  the waiting entry was already approved before the first load, there are 11.
- **8 made-up nightly backup runs** (the 7 days before the load, plus the monthly one on the 1st; in the first week of a month the
  last 8 days) and **1 made-up automatic restore test** that passed. They are **not real backups**: no file exists, nothing can be
  restored from them, they are never pruned, never picked by the restore check and never used by the audit check. They are not
  added when the database already has real backup runs. A day after the newest demo run (from 04:00 on the load day) "Last
  backup" says "too old: no backup in time", which is right.

No email is queued (the sample notices have no delivery row), no event or audit row is written and no file is created. Like the demo books, these are skipped when
`NODE_ENV=production` or `SEED_DEMO_FINANCE=0`, never go into the test database, and can only be removed with
`npm run db:reset -w backend`. Then the demo logins if you have none:
`$env:DEMO_PASSWORD = "choose-a-password"; npm run db:seed:passwords -w backend`.

### 3. Backups (optional on a development computer)

Everything has a safe default: **backups are off** until `BACKUP_ENABLED=true`, so a development computer and the automated
tests never write one. The scheduled jobs of Module 12 have no switch of their own: like the monthly scorecards they are armed only
while `OUTBOX_DISPATCH_INTERVAL_MS` is above 0 (`0` switches them off, as the tests do). The backup jobs also need
`BACKUP_ENABLED=true`. Times (Pakistan time): audit chain check 01:45, nightly backup 02:00, restore check 03:00 on the 2nd of
each month, daily summary 08:30 Monday to Friday (see "Mail and the two background switches" below).

| Variable | Default | What it does |
|---|---|---|
| `BACKUP_ENABLED` | `false` | `true` turns the nightly backup, the monthly restore check and the "Back up now" button on. Needs `BACKUP_ENCRYPTION_KEY` |
| `BACKUP_TARGET` | `local` | Where the copies go. Only `local` (a folder) exists. The off-site copy (below, "3b") is a second copy of these files on your own server |
| `BACKUP_LOCAL_DIR` | `./.local-backups` | The backup folder. **A folder on drive C: is refused** (the screen then says backups are not set up), also the top of a drive. The default sits inside the project, so on a project on C: you must set it, for example `D:/aceva-backups` |
| `BACKUP_ENCRYPTION_KEY` | none | 32 random bytes written as **base64** (like `DATA_ENCRYPTION_KEY`). Required when backups are on, and it must differ from `DATA_ENCRYPTION_KEY` (the API refuses to start otherwise). Without it a backup cannot be opened: keep a sealed offline copy |
| `BACKUP_ENCRYPTION_KEY_ID` | `b1` | A name for the key, written into each copy's manifest, so keys can be rotated |
| `BACKUP_PG_DUMP_PATH`, `BACKUP_PG_RESTORE_PATH` | `pg_dump`, `pg_restore` | The PostgreSQL tools: a program path, or the `bin` folder. On the development computer `D:/PostgreSQL/17/bin` |
| `BACKUP_RESTORE_TEST_DATABASE_URL` | none | Reserved for an automatic restore into a scratch database. **Not used yet**: the monthly check does not restore into a database. If set, the name must contain `restore_test` |

Make a key in PowerShell (either way), then put it in `backend/.env`. Never commit it, mail it or paste it in a chat:

```powershell
$b = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
[Convert]::ToBase64String($b)
# or: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Lines to add to `backend/.env` on the development computer:

```
BACKUP_ENABLED=true
BACKUP_LOCAL_DIR=D:/aceva-backups
BACKUP_ENCRYPTION_KEY=<the key you made>
BACKUP_PG_DUMP_PATH=D:/PostgreSQL/17/bin
BACKUP_PG_RESTORE_PATH=D:/PostgreSQL/17/bin
```

**The right to delete.** The user the API runs as needs the right to create **and delete** files in the backup folder. On the
development computer drive D: gives ordinary users the right to create and change files but **not to delete** them, and a new
folder on D: takes this over. So create `D:\aceva-backups` yourself before the first backup and give your Windows user
**Modify** on it (right-click the folder, **Properties**, **Security**, **Edit**, add or pick your user, tick **Modify**;
Windows may ask for an administrator). Without it a backup still works and can be checked and restored, but old copies are
never removed (the server log says "Retention could not remove backup ..."), every file keeps a second name ending
`.partial-...` (the same file, not extra space), and after a restore you cannot move the newer manifests out of the folder
(`docs/RESTORE.md`, section 5).

**Where the copies go:** under the folder, `db/` (encrypted database copy), `files/` (encrypted copy of `FILE_STORAGE_ROOT`) and
`manifest/` (a short plain text file: sizes, checksums, key fingerprint, the audit log's newest chain row). The server keeps 30
daily and 12 monthly copies (fixed in the program, not a setting) and removes only files it made itself. While backups are on, the
nightly audit check also reads the manifests in this folder. **After resetting or re-seeding a development database, point
`BACKUP_LOCAL_DIR` at a new empty folder**, or the old manifests make the check report a broken log (see `docs/RESTORE.md`,
section 5). Restoring is described in `docs/RESTORE.md`.

### 3b. Off-site copy on your own server (optional; the owner's KVM2 VPS)

After each backup the same three files can be sent to a second server over SSH, checked there with SHA-256 and kept in step with
the retention. **Off until all five main settings are filled**; the server then starts as before without them. Setting up the
server, the key and the pinned host key step by step: **`docs/VPS-BACKUP-SETUP.md`**.

| Variable | Default | What it does |
|---|---|---|
| `BACKUP_OFFSITE_SSH_HOST` | none | The second server: an IP address or a name (never this computer: `localhost` is refused) |
| `BACKUP_OFFSITE_SSH_PORT` | `22` | Its SSH port |
| `BACKUP_OFFSITE_SSH_USER` | none | A user made only for backups, without sudo (`root` is refused) |
| `BACKUP_OFFSITE_SSH_PATH` | none | The folder there, for example `/srv/aceva-backups` (letters, digits, `.`, `_`, `-`; no spaces) |
| `BACKUP_OFFSITE_SSH_KEY_FILE` | none | The private key made for this (no passphrase; not the `.pub` file) |
| `BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE` | none | The file that pins the server's host key |
| `BACKUP_OFFSITE_SSH_BIN`, `BACKUP_OFFSITE_SCP_BIN` | Windows' OpenSSH, else the PATH | Full paths of the `ssh` and `scp` programs |

A partly filled or invalid set stops the start with a message that names the setting (never a value of a key file). After filling
them, check with `npx tsx scripts/backup-offsite-check.ts` (from `backend/`), then restart the API. The copy needs
`BACKUP_ENABLED=true`; the hourly retry (job `backup.offsite_retry`) also needs `OUTBOX_DISPATCH_INTERVAL_MS` above 0.
Without a real server nothing connects anywhere; the tests use stand-in `ssh` and `scp` programs.

### 4. Mail and the two background switches

Every email goes through the same mailer as before (`SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM`, default
`Aceva <no-reply@acevatech.com>`). Locally keep Mailpit running (SMTP 1025, inbox http://127.0.0.1:8025): notices, the daily
summary and alert mails arrive there. Module 12's notices live in the notification core, so **two switches** matter. A server
must keep both on; the defaults are right (leave them unset, or set them as below):

| Setting | Keep | What stops when it is off |
|---|---|---|
| `BACKGROUND_WORKERS` | `on` (the default, except under `NODE_ENV=test`) | The notice readers (also Module 12's `m12-notifications`) and the email sender of the notification core: no new notices and no notification email, the daily summary mail included. It also stops the background work of Modules 13 to 16 |
| `OUTBOX_DISPATCH_INTERVAL_MS` | above `0` (default `5000`) | The older mailers (tasks, scorecards, activity alerts), the month-close snapshot and every Module 12 job: the audit chain, the nightly backup, the restore check and the **daily summary** |

A routine mail to a manager is **held for the daily summary** instead of being sent at once, so it arrives only while **both**
switches are on. With `OUTBOX_DISPATCH_INTERVAL_MS=0` no summary is made, and a summary missed by more than 6 hours is never
made up: the held mail never arrives (the notice is in the bell only). With `BACKGROUND_WORKERS=off` the readers make no
notice and the core sends no mail; what is queued waits, but an event older than 48 hours when the switch is on again makes no
Module 12 notice at all, so its held mail never arrives either. A notice whose mail an older mailer sends also needs
`OUTBOX_DISPATCH_INTERVAL_MS` above 0. The company
switch "Notification emails" (`/settings/modules/notifications`) only holds mail back; it is sent once it is switched on again.
Events older than 48 hours make no notices, and a new reader never reads what was written before its first start, so the first
start of Module 12 on an old database does not send old task, leave or payroll mail.

### 5. Build, start, and the first start

`npm run build -w backend`, then `npm start -w backend` (http://localhost:4000/api/docs, tags `audit`, `backups`,
`notifications`, `settings`, `dashboard`). On start-up the API links the existing audit rows into the chain (within about a
minute). The integrity check runs at 01:45 Pakistan time; when today's 01:45 has already passed and today's check has not run,
it runs at once. A server first started before 01:45 shows "Never checked" until then.

### 6. Show Module 12 on the website against the real API

In `frontend/.env.local` set `NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1` and the full list

```
NEXT_PUBLIC_LIVE_MODULES=m1,m2,m3,m4,m5,m6,m7,m8,m9,m10,m11,m12
```

(or `NEXT_PUBLIC_API_MODE=live`), then restart the website (`npm run dev -w aceva-digital-system-web`) and open
http://localhost:3000. `m12` switches all of Module 12. Add `m13` to `m16` to show the later modules too: their Home cards then
show the modules' own figures instead of "Available when Module N is switched on". Each part of Module 12 has its own flag, used
instead of `m12`:

| Flag | Switches | Needs live as well |
|---|---|---|
| `m12a` | the audit log screen | `m1`, `m2`, `m3` (names) |
| `m12b` | Settings, Backups | `m1`, `m2` |
| `m12c` | the bell, the Notifications page and the email preferences | `m1`, `m2` |
| `m12d` | the Home screens (`GET /dashboard/home`) | `m1`, `m2` and `m5` to `m9` for the module data; `m11` for the finance cards |
| `m12e` | Settings (company, alert rules, retention, security, history, linked panels) | `m1`, `m2`; a linked panel also goes live with its own module (`m5` task sizes, `m8` tax slabs, `m9` finance panels) |

The Home finance cards come from Module 11 (`m11`); without it Home says "Available when Module 11 is switched on". The browser
tests switch on `m1` to `m15` except `m4` (`e2e/playwright.config.ts`). These flags are also listed in `frontend/.env.example`.

### 7. The Module 12 tests

The database tests use the approved disposable test database in `TEST_DATABASE_URL` (see "Test database guard" above),
rebuilt for every run, so run them only when no other test run is going: `npm run build:contracts`, then
`npm test -w backend -- m12-` (15 database files: `m12-schema`, `m12-migration`, `m12-audit-chain`, `m12-audit-break`,
`m12-audit`, `m12-settings`, `m12-settings-routes`, `m12-backup`, `m12-backup-cli`, `m12-offsite`, `m12-notifications`,
`m12-mail-routing`, `m12-dashboard`, `m12-integration` and `m12-handcheck`, which follows the check by hand in
`docs/M12-ACCEPTANCE.md`; the filter also picks the rule test `src/common/m12-sql-lists.test.ts`). `m12-offsite` never opens a
network connection: small stand-in `ssh` and `scp` programs keep the "server" in a folder on this computer; it needs a folder
where files can be deleted (on this computer your temporary folder on drive C:, or set `ACEVA_TEST_DELETABLE_DIR`).
`m12-backup`, `m12-backup-cli` and `m12-handcheck` also run the real `pg_dump` and `pg_restore` when they are found in
`D:/PostgreSQL/17/bin` (the folder is written at the top of each of the three test files; elsewhere those parts are skipped or
use a made dump, with a message). They and `m12-integration` write test backups only on a drive other than C: (set `TMP` and
`TEMP` to a folder on D: if your temporary folder is on drive C:). Rule tests without a database, from `backend/`:
`npx vitest run --config vitest.unit.config.ts src/audit src/backup src/notifications src/settings-admin src/dashboard`.
Contracts: `npm test -w @aceva/contracts`. Browser tests: `e2e/m12-system-live.spec.ts` (these screens) and
`e2e/m12-live.spec.ts` (the notification core).

**Deployment note (production).** Use two database users (an owner for migrations, a limited runtime user for the API): the
audit chain, like the statements, is protected by triggers that the table's owner can switch off. Give the backup folder to a
user the API runs as, set up the off-site copy (`docs/VPS-BACKUP-SETUP.md`) and the key custody (`docs/RESTORE.md`), and keep
the clock correct (the jobs and the Pakistan-day filters depend on it). If the application is hosted on the same server as the
off-site copy, that copy is not off-site: use a second place.

## Not used locally (on purpose)
MinIO or any other object storage: uploaded files are kept in the private folder `FILE_STORAGE_ROOT`
(`backend/.local-storage` by default, ignored by Git).
