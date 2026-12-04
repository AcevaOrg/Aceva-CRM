# Testing all modules: integration, website and browser (2026-12-05)

One full pass over every layer, on the local test database (never Supabase). Result: **everything passes**.

| Layer | What it covers | Result |
|---|---|---|
| Static | type checks and lint, backend, website, shared contracts | no errors |
| Contracts | `packages/contracts` (PKR-only rules and every schema) | 108 of 108 |
| Website | `frontend` unit and screen-logic tests (22 files, includes the notification pop-up rules) | 205 of 205 |
| Backend integration | all backend files, unit and database (129 files, real PostgreSQL and Redis, real ClamAV for file scanning) | 2235 of 2235 |
| Browser | Playwright in Chromium against the real backend and the real website, all modules live (m1 to m9, m12 to m16) | 134 of 134, 21 minutes |
| Extension and Windows helper | `browser-extension` (`npm test` inside that folder) | 17 of 17 |
| API checks | the Postman collection `docs/postman` (newman) against the real backend and the live-mode website | 33 requests, 38 checks, 0 failed |

## What the first pass found, and what was done

| Finding | Cause | Fix |
|---|---|---|
| `deploy-money` failed (1 test) | it still created a subscription in USD; subscriptions are PKR only since 2026-12-04 | the test now uses PKR |
| `m14-clamav` failed (2 tests) | no ClamAV scanner was running on the test PC | scanner installed and started (steps below); both pass |
| Four browser specs failed when the whole suite ran, but passed alone (`m6-live` team list, `m7-m9-integration`, `m8-live`, `m9-live`) | an earlier spec (`m3-live`, "HR sets the last working day") made the demo Finance officer ACV-0010 leave the company, and the later specs use that person. The specs are in different modules and were written separately; CI does not run the browser tests | `m3-live` now creates its own finance lead and two reports and lets that person leave. ACV-0010 stays untouched |
| The new all-screens spec could have left stale saved logins | finance sessions end after 10 idle minutes, and the spec runs for about 9 minutes | the spec signs in with throw-away windows and does not write the saved logins other specs reuse |

No product bug was found in this pass. The only code changes were to tests.

## New browser specs

- `e2e/all-modules-smoke.spec.ts`: 6 people (CEO/Owner, Director, CTO, a developer, a salesperson, the finance officer) open 42 screens each: 252 screen loads. Every screen must open with no crash, no server error (5xx), no refused request that is not an access answer (400, 422, 429), no error in the page and no "Something went wrong". This covers the screens the other specs do not visit (Module 4 activity, Module 10/11 statements and insights, Module 16 integrations, the audit log).
- `e2e/costing-and-popups.spec.ts`: PKR-only subscriptions, deals and targets in the real browser and API (USD and EUR are refused with 400, no currency named means PKR), and the new-notification pop-up (a real leave request makes a toast appear within the poll time; "View" opens Approvals and marks it read; nothing pops up for notifications that were already there).
- `e2e/m13-live.spec.ts` and `e2e/m15-live.spec.ts` were updated for PKR (the create-deal dialog says "Estimated value (PKR)" and has no USD).
- `e2e/playwright.config.ts` now builds the website with `m4` and `m16` live as well, so their screens are tested.

## How to run it again

Needs PostgreSQL, Redis, Mailpit (SMTP 1025) and the ClamAV daemon (port 3310) running.

1. Backend, all files (through the shared test-database gate): `cd backend`, then `npx vitest run`.
2. Website: `npm run test -w aceva-digital-system-web`. Contracts: `npm run test -w @aceva/contracts`. Static: `npm run typecheck`, then `npm run lint -w aceva-digital-system-web` and `npm run lint -w backend`.
3. Browser, built first so the two builds do not run at the same time (see the comment in `e2e/playwright.config.ts`):
   - `npm run build:contracts` and `npm run build -w backend`
   - in `frontend`: `next build` with `NODE_ENV=production`, `NEXT_PUBLIC_API_MODE=mock`, `ALLOW_DEMO_BUILD=true`, `NEXT_PUBLIC_LIVE_MODULES=m1,m2,m3,m4,m5,m6,m7,m8,m9,m12,m13,m14,m15,m16` and `NEXT_PUBLIC_API_URL=http://localhost:4100/api/v1`
   - from the repository root, with `PW_PREBUILT=1`, `CLAMD_EXE` and `CLAMD_CONF` set: `npm run test:e2e`
4. Postman checks: needs a website built in live mode with the API on its own address (`NEXT_PUBLIC_API_MODE=live`, `NEXT_PUBLIC_API_URL=/api/v1`). The sign-in guard in `frontend/src/proxy.ts` only applies to that kind of build, so a demo build answers 200 and the check fails. Run it on a freshly reset test database: its last request deliberately trips the sign-in rate limiter, and the limiter state is kept in the database, so a second run without a reset fails the first login checks with `rate_limited`.

Two traps on Windows. In Git Bash, `NEXT_PUBLIC_API_URL=/api/v1` is rewritten to `C:/Program Files/Git/api/v1`; set it from PowerShell or with `MSYS_NO_PATHCONV=1`. And the ClamAV program files must stay in one folder with their `certs` folder; the daemon will not start without it.

## ClamAV on a Windows test PC (for Module 14 file scanning)

1. Download the Windows zip from the ClamAV releases page and check it against the published checksum. Extract it into its own empty folder.
2. Make a run folder with a `db` folder inside it, and two small files:
   - `freshclam.conf`: `DatabaseDirectory <run folder>\db` and `DatabaseMirror database.clamav.net`
   - `clamd.conf`: `DatabaseDirectory <run folder>\db`, `TCPSocket 3310`, `TCPAddr 127.0.0.1`
3. Run `freshclam.exe --config-file=<freshclam.conf>` once (about 115 MB of signatures).
4. Start `clamd.exe --config-file=<clamd.conf> --foreground`; it listens after about 15 seconds. Set `CLAMD_EXE` and `CLAMD_CONF` to these two paths for the browser run (one browser test stops and restarts the daemon on purpose).

## Not covered

- The live server (it cannot be reached from here) and the Supabase staging database (never used for tests).
- Real outgoing mail (Mailpit catches it in tests).
- The real Windows helper on a desktop and the extension inside a real Chrome profile (their node tests pass; the hand check is in `docs/ADDON-ACCOUNTS-AND-BROWSER-TAB.md`).
- The browser tests are still not part of CI (they need Mailpit, ClamAV and the Playwright browsers).
