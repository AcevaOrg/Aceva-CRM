# Speed

December 2026. Why the system felt slow, what was changed, and the rules that keep it fast. Written for whoever works on the
backend or the website next.

## What was slow

The API runs on a developer computer in Karachi and its database is Supabase in Mumbai. Measured from that computer (read-only
`SELECT 1`, Supabase session pooler):

| | Supabase from Karachi | local PostgreSQL |
|---|---|---|
| One query on an open connection | 146 ms on average (69 to 391 ms) | 1 ms |
| Opening a new connection | 0.6 to 1.7 seconds | 0.1 s |

So the cost of a request is **the number of database steps one after another**, times about 150 ms. A "step" is a round trip;
queries asked together cost one step. Three things made the number of steps large:

1. **Idle connections were closed after 10 seconds** (the `pg` default), so the first request after a quiet moment paid a
   new connection (up to 1.7 s). With connections kept open the same request took under 100 ms.
2. **Every signed-in request ran about 11 steps before its own work**: the session record, the person's login state (3 steps,
   because Prisma loads each level of related records in its own round trip), who the person is (2 steps), what they may do
   (5 steps), one after another. Prisma 7 has no "join" option for this (`relationLoadStrategy` is not accepted).
3. **Handlers waited for reads that do not depend on each other**, for example the approvals inbox asked each module in turn
   (49 steps).

## What changed

| Where | Change |
|---|---|
| `backend/src/prisma/connection.ts`, `prisma.service.ts` | `apiPoolConfig`: connections stay open (at least 2, for 10 minutes when unused), TCP keep-alive, the first 2 are opened at start-up. Seed scripts and tests keep `utcPoolConfig` so they end when done |
| `backend/src/access/access-facts.ts` | The three lookups every request needs (login state, actor, permissions) are each ONE SQL statement. Nothing is cached: the data is read fresh on every request, as the comments in `PermissionService` and `AuthStateService` require. `test/access-facts.test.ts` compares them with the old nested queries for every person, in unusual states too (ended duty, locked, disabled, no login, authenticator, left; two-step login on and off) |
| `access.guard.ts`, `session-identity.provider.ts`, `session.service.ts` | The cookie says who it claims to be, so the person's details and permissions are read at the same time as the session is verified (1 step, not 3). They are only used when the verified session names the same person, and all checks keep their order. `peek()` grants nothing |
| `auth.controller.ts`, `auth.service.ts` | `/auth/me` reuses the login stage the guard found and reads permissions and login state together |
| `approvals-inbox.service.ts` | The modules are asked together; the result is put together in provider order as before |
| `attendance.service.ts`, `leave.service.ts`, `corrections.service.ts`, `billing.service.ts` | Independent reads run together (today, the leave and corrections lists, the billing overview) |
| `frontend/src/lib/api/http.ts` | The same read asked twice at the same moment is sent once (`sharedGet`). Only requests in flight are shared, nothing is kept, and each caller gets its own copy |
| `frontend/src/features/approvals/hooks.ts` | The menu's approvals badge asks 1.5 seconds after the app opens, so the screen's own data goes first |
| `frontend/src/components/layout/providers.tsx` | Every pop-up (toast) goes away after 3 seconds |

## Numbers

Measured with the real compiled backend against the LOCAL test database with every query delayed by 146 ms (a stand-in for the
distance), signed in as the Director. One request, milliseconds:

| Request | Before | After |
|---|---|---|
| `/auth/me` | 2820 | 506 |
| `/org/tree` | 2203 | 938 |
| `/employees` | 2077 | 624 |
| `/attendance/today` | 2446 | 946 |
| `/tasks?scope=mine` | 2385 | 825 |
| `/holidays` | 1115 | 479 |
| `/notifications` | 1106 | 517 |
| `/approvals` | 7507 | 1782 |

The website, signed in as the Director with the same 146 ms: from pressing Sign in to the home screen, 5.8 to 7.0 seconds with
the development server (`next dev`) and 3.8 seconds with the production build (`next start`).

## How to run it fast

* **The website: use the production build, not `next dev`.** The development server compiles each screen the first time it is
  opened, and `turbopackFileSystemCacheForDev` is off, so every restart compiles everything again.
  `ALLOW_DEMO_BUILD=true npm run build -w aceva-digital-system-web` (needed while `NEXT_PUBLIC_API_MODE` is not `live`), then
  `npm run start -w aceva-digital-system-web`. The `NEXT_PUBLIC_*` values are fixed at build time: build again after
  changing `frontend/.env.local`.
* **The API:** `npm run build -w backend` before `npm start` (it runs `dist/`). Every call the API makes to a database far away
  costs about 150 ms; for everyday work a local PostgreSQL (`aceva_dev`) is about 100 times faster than Supabase from here.
  Keep the API near its database on a real server.

## Rules that keep it fast

1. Count **steps**, not queries. Reads that do not depend on each other go into one `Promise.all`.
2. A nested `select` or `include` costs one step per level. In code that runs on every request, read what you need with one
   statement (see `access-facts.ts`) or with flat queries asked together.
3. Do not put a cache in front of the access checks. They are read fresh on purpose, so a change of role, duty or login applies
   on the very next request.
4. A new screen that needs a list of everything on every page (like the approvals badge) should ask for a count, not the list.

## Watching it: what the server tells you

Speed work only holds if someone can see when it slips. The API now reports on itself:

* **Slow requests** are written to the log as one warning line: `GET /api/v1/tasks/:id -> 200 in 1433 ms (request <id>)`.
  The route is the pattern written in the code (never the real address), so ids and search words do not reach the log. The
  threshold is `SLOW_REQUEST_MS` (default 1000; 0 switches the line off). The health check is counted but never logged.
* **Slow database statements** are written the same way: `612 ms: SELECT ... WHERE id = $1`. Only the SQL text is logged, with
  its `$1` placeholders and never the values. Threshold `SLOW_QUERY_MS` (default 500; 0 = off). `request <id>` matches the
  `X-Request-Id` header of the answer and the audit log.
* **`GET /api/v1/health`** (public) now answers **503** with `"status":"degraded"` when the database does not answer, so any
  outside uptime monitor that only looks at the status code sees it. It still tells nothing else.
* **`GET /api/v1/health/details`** (needs `backup.view`: Owner, Director, CTO) gives counts and times only: the database pool
  (open, idle, waiting), Redis, how long the server's single thread was blocked, events and event-reader deliveries that are
  retrying or were given up on, overdue and stuck background jobs, request counts by status class, the slowest and busiest
  routes, the slowest statements, memory. `level` is `ok`, `warning` or `problem`, with the `reasons`. The figures start again
  at every restart (the log is the long record).
* **Outside alert (set up by a person):** point an uptime monitor (UptimeRobot, Better Stack, or similar) at
  `https://<site>/api/v1/health` every minute, expecting status 200, and send its alerts to a chat or a phone that does not
  depend on this server's own mail.

## Indexes on foreign keys

PostgreSQL does not index the column of a foreign key by itself. Migration `20261213090000_foreign_key_indexes` adds 33 for
columns that code looks rows up by (replies to a message, payslips of a run, readers of an outbox event, leads of an import
batch, a person's payroll items, and so on). The other 39 unindexed foreign keys are "who did it" columns (`approved_by`,
`set_by`, `actor_id`, `created_by` ...): nothing reads rows by them and employees are never deleted, so they stay as they are.
Add an index the day a new screen filters by one of them. Supabase's "unused index" list means nothing while the data is this
small (the biggest table has under 4,000 rows); look at it again with real volume.

## Not done, and why

* The approvals inbox is collected on the website from several modules; some of them load in the background and then refresh
  the inbox once, so `/approvals` and `/billing/overview` are asked twice when the Director's home opens. Fixing it means
  changing how the inbox is collected (one count endpoint on the server).
* A home screen that needs about 25 calls still queues behind the browser's 6 connections per address and the pool of 10
  database connections. HTTP/2 on the server and one "start-up" endpoint for the directory and `/auth/me` would remove most of
  that wait.
* Replacing the website's page routing with React Router: the site uses Next.js's own router, which already switches screens
  without reloading the page (a menu click took 0.6 to 1.3 seconds here, nearly all of it waiting for the server). Another router
  would not change that; it would mean rewriting every screen.
