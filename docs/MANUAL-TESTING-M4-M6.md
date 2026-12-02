# Manual testing guide: Modules 4, 5 and 6

How to test **Module 4 (activity tracking)**, **Module 5 (tasks, size and deadline)** and **Module 6 (performance and
results)** by hand, at three levels: **unit**, **integration** and **system**. Written on 19 November 2026 against the
merged code (Modules 1 to 9), on a Windows computer with PostgreSQL 17, Redis (Memurai) and Mailpit.

Final company structure: Level 1 CEO / Founder / Owner (one person, sees everything, view only), Level 2 Director (the
only approver, also HR and sales-manager duty), Level 3 CTO (runs the developers and SQA), Level 4 Sales and Finance,
Level 5 Developer / SQA.

**Who this is for.** The tester (Usman) doing the first full browser check of Modules 4 to 6, written plainly enough for Samad
(SQA) to repeat. Every command is for **PowerShell** (the blue window), run from the project folder, unless it says otherwise.
When every part passes, the three acceptance documents can change from "BUILT, NOT YET ACCEPTED" to "ACCEPTED" (Part D).

**What is not covered.** Modules 1 to 3 and 7 to 9 are used only as the sign-in, people, organisation and calendar behind
Modules 4 to 6, plus one smoke pass (ST-09). The things listed under "Not bugs" in section 1.5 are known and deferred.

---

## Contents

1. [How this guide works](#1-how-this-guide-works)
2. [Set up the test environment](#2-set-up-the-test-environment)
3. [Part A: unit tests](#part-a-unit-tests-one-rule-one-field-one-endpoint)
4. [Part B: integration tests](#part-b-integration-tests-parts-working-together)
5. [Part C: system tests](#part-c-system-tests-the-whole-product-as-real-people-use-it)
6. [Part D: bugs, results and sign-off](#part-d-bugs-results-and-sign-off)
7. [Appendices](#appendix-a-powershell-and-sql-cheat-sheet)

---

## 1. How this guide works

### 1.1 The three levels

| Level | The question it answers | What you test here | How |
|---|---|---|---|
| **Unit** (Part A) | Does one rule, one field or one endpoint give the right answer on its own? | The score formula and bands, the deadline and workload rules, the task status machine, the idle rule, the alert thresholds, one field at a time, one database rule at a time | Automated unit tests as a checkpoint, then boundary values typed into the real screens, the API called directly from the browser console, and SQL in `psql` |
| **Integration** (Part B) | When two or more parts are joined, does the hand-over work? | Module to module (sign-in to activity, tasks to performance, org to task assigning), app to database, mail, the job runner and the shared approvals inbox | Short two-person flows across two browser windows, checking the screen, the email and the database each time |
| **System** (Part C) | Does the finished product work for real people over a whole story, safely, and recover from trouble? | A full month with every role, who sees what, security and privacy, double clicks and races, time zones, restarts, usability, speed, regression | Long scenarios from a clean database, plus time-boxed exploratory sessions |

Techniques used: **boundary values** (just below, on and just above a limit), **equivalence classes** (one example per
kind of input), **negative testing** (what must be refused), **state transitions** (every status and who may move it),
**role-based testing** (the same screen as each role), and **exploratory testing** (free, time-boxed, with a goal).

### 1.2 Case format and results

Each case has an **ID** (`UT-` unit, `IT-` integration, `ST-` system), **steps**, and **Expected**. Mark the result line:
`Pass`, `Fail` or `Blocked` (could not run, say why). **Pass only when every Expected line is true**, including the
email and the database where it says so. If something is different but harmless, still mark Fail and give it the Low
severity; the owner decides later. Write the case ID in the bug log (Part D) and keep a screenshot named after it
(for example `IT-14-approved.png`) in a folder such as `C:\Users\Usman\Desktop\aceva-test-evidence`.

Wording in quotes is taken from the screens and from the acceptance documents (`docs/M4-ACCEPTANCE.md`, `M5-`, `M6-`).
If the screen says something a little different, that is a Low bug (wording), not a reason to stop.

### 1.3 Suggested order and time

| Phase | What | Time | Clean database needed first? |
|---|---|---|---|
| 0 | Set up (section 2) | 45 min | Yes, once |
| 1 | Part A unit tests | 1.5 h | No (the baseline from phase 0) |
| 2 | Part B, Module 4 cases (IT-01 to IT-11) | 1.5 h | No |
| 3 | Part B, Module 5 cases (IT-12 to IT-25) | 2.5 h | No |
| 4 | Part B, Module 6 cases (IT-27 to IT-38) | 1.5 h | No. IT-30 (run the current month) cannot be undone |
| 4b | IT-26 (a person leaves), the very last case of Part B | 20 min | No. It ends a demo person's employment and would change the Module 6 numbers, so it comes after IT-38 |
| 5 | **Reset the database**, then Part C system tests | 3 to 4 h | Yes |
| 6 | Part D: bug log, results, sign-off | 30 min | No |

Total: one long day, or two comfortable days. Parts can be shared: one person on the M4 cases, one on M5, then both on M6.

### 1.4 Severity

| Severity | Meaning | Examples |
|---|---|---|
| **Critical** | Data loss or corruption, a security hole, a wrong score or rating shown as final, nobody can sign in | A developer opens another person's scorecard; a scorecard number can be edited; the API crashes |
| **High** | A feature or a flow does not work, or somebody sees or does something their role forbids | Assign task fails; a reviewer approves their own task; a needed email never arrives |
| **Medium** | Works but wrong in a visible way, with a workaround | Wrong count, wrong date shown, a warning that does not appear |
| **Low** | Wording, spacing, cosmetic | A label differs from the document; a toast too short |

### 1.5 Not bugs (known, documented, deferred)

Do not log these as failures. If you want them changed, add them to the open-decisions list (ST-12).

- Between **20:00 and 07:00 Pakistan time** every sign-in raises a Low "Login outside working hours" alert and two emails.
- Five wrong passwords from this computer slow its next sign-ins (up to 5 s each); 15 failures in 15 minutes block it for
  up to 15 minutes. Run the lock test (IT-05) **once**, then wait 15 minutes before repeating it.
- Addresses show as `::ffff:127.0.0.1` (the IPv6 form of this computer). `psql` shows times in Pakistan time (`+05`);
  the acceptance documents quote UTC for the same moment.
- **Attendance is "Not available yet"** on every scorecard, and **Sales scorecards have no score** ("Sales figures arrive with
  the Sales module"). A score is worked out from the measured figures only; nothing is made up.
- Not built yet: sales-tool activity (M16), the retention clean-up of old tracking data, storing the tracking-policy tick
  at first login (F4), a settings screen for alert rules, the size table and the holiday calendar (M12), the bell
  notifications (M12), a department picker for score weights, projects and clients as a real module (five demo projects only).
- The task list hides tasks closed more than 90 days ago unless asked. Up to one second of activity records can be lost if
  the API process is killed (not stopped normally).
- This guide quotes **October 2026** as the month that just closed and **November 2026** as the current month. On another date
  shift the months by the same amount (in December, November is the closed month).

### 1.6 Code state before you start (checked 19 November 2026)

| Check | Result |
|---|---|
| Contract tests (`packages/contracts`) | 37 passed |
| Backend unit tests (no database rows needed), all modules | 39 files, 576 tests passed (Module 4: 106, Module 5: 154, Module 6: 195) |
| Database tests for Modules 4, 5, 6 (10 files) | 294 tests passed |
| Browser tests (`e2e/`, Playwright) | Not run on this machine. No Module 4 browser test exists |
| Hand-check in the browser | **Never done for Modules 4 to 6.** Module 4's steps 7 to 19 were checked through the API only. Expect to find screen problems; that is what this guide is for |

---

## 2. Set up the test environment

### 2.1 The computer

1. Free space on `C:` of at least 3 GB: `Get-PSDrive C | Select-Object @{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}}`
2. Close Chrome tabs and other heavy programs. The website's dev server uses a lot of memory. Do not run the automated
   tests (`npm test`) while you test in the browser, and run only one automated test run at a time.
3. Windows Update paused (it filled the disk before).

### 2.2 Start the services

Open **separate PowerShell windows** and leave them open. Run each from the project folder
(`c:\Users\Usman\Desktop\Aceva Projects\Aceva-CRM`).

| Window | Command | Check |
|---|---|---|
| (none) | `Get-Service postgresql-x64-17, Memurai` | Both `Running`. If not: `Start-Service postgresql-x64-17` and `Start-Service Memurai` (as administrator) |
| 1: Mailpit | `mailpit` (if not found: `& "$env:LOCALAPPDATA\Microsoft\WinGet\Links\mailpit.exe"`) | Inbox opens at http://127.0.0.1:8025 |
| 2: API | `npm run build:contracts`, then `npm run build -w backend`, then `npm start -w backend` | http://localhost:4000/api/v1/health shows `"status":"ok","database":"up"`. API documentation: http://localhost:4000/api/docs |
| 3: Website | `npm run dev -w aceva-digital-system-web` | http://localhost:3000 shows the login page. **Always type `localhost`, never `127.0.0.1`** |

`frontend\.env.local` must contain `NEXT_PUBLIC_LIVE_MODULES=m1,m2,m3,m4,m5,m6,m7,m8,m9` and
`NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1` (it does today). A module left out of the list shows demo data. After
changing the file, stop the website (Ctrl+C) and start it again.

Quick port check (all six should say LISTENING once everything is started):

```powershell
foreach ($p in 5432,6379,1025,8025,4000,3000) { $c = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue; "{0,5}  {1}" -f $p, $(if ($c) { "LISTENING" } else { "not running" }) }
```

`backend\.env` must keep `GEOIP_RANGES=127.0.0.0/8=Karachi` (it does) so sign-ins from this computer show the city "Karachi",
and must not set `OUTBOX_DISPATCH_INTERVAL_MS=0` (that switches off alerts, reminders and the monthly job).

### 2.3 Helpers for PowerShell (paste once into every PowerShell window you use for testing)

```powershell
# 1. Database: sql "SELECT ...;"   (end every statement with a semicolon; quotes and several statements are fine)
$db = ((Get-Content backend\.env | Where-Object { $_ -match '^DATABASE_URL=' }) -replace '^DATABASE_URL=','').Trim()
function sql([string]$q) { $q | & "D:\PostgreSQL\17\bin\psql.exe" $db -P pager=off }

# 2. Two-step login codes: totp "THE KEY"   (the key the setup screen shows, spaces allowed)
function totp([string]$Key) { node -e "import('otplib').then(m=>console.log(m.generateSync({secret:process.argv[1].replace(/\s/g,'')})))" $Key }

# 3. Optional: the last 50 emails in Mailpit without opening the browser
function mails { (Invoke-RestMethod "http://127.0.0.1:8025/api/v1/messages?limit=50").messages | Select-Object @{n='Time';e={([datetime]$_.Created).ToString('HH:mm:ss')}}, @{n='To';e={($_.To | ForEach-Object Address) -join ','}}, Subject | Format-Table -AutoSize -Wrap }
```

Try them: `sql "SELECT count(*) AS people FROM employees;"` prints a table with a number; `totp "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"`
prints six digits. A destructive test must always be wrapped so it can be undone: `sql "BEGIN; <statement>; ROLLBACK;"`.

### 2.4 A clean database (do this now, and again before Part C)

Run the reset yourself, in your own PowerShell window. Start **Mailpit first** (window 1: the "drafts are waiting" mail
of the monthly job is sent once, at the API's start, and is lost if Mailpit is off). Stop the API (Ctrl+C in window 2) before the reset.

```powershell
npm run db:reset -w backend
npm run db:seed
$env:DEMO_PASSWORD = "Aceva12345"; npm run db:seed:passwords -w backend
npm start -w backend
```

Wait about 30 seconds after the API starts (it makes October's scorecards), then check the baseline:

```powershell
sql "SELECT count(*) AS people FROM employees;"
sql "SELECT month, status, count(*) FROM scorecards GROUP BY 1,2 ORDER BY 1,2;"
sql "SELECT count(*) AS tasks FROM tasks;"
sql "SELECT dedupe_key, status FROM scheduled_jobs WHERE type = 'scorecard.monthly' ORDER BY 1;"
```

Expected: `people` 12; scorecards `2026-10` draft 10 and `2026-10` released 1 (no November yet); `tasks` 0; jobs
`scorecard.monthly:2026-10` succeeded and `scorecard.monthly:2026-11` pending. A reset also forgets every two-step
login: set it up again for the four people in 2.5 (it takes a minute each).

### 2.5 The people

Everyone signs in with the Emp-ID and the password **`Aceva12345`**. Times on screen are Pakistan time.

| Emp-ID | Name | Role (level) | Reports to | Two-step code | Use for |
|---|---|---|---|---|---|
| ACV-0001 | Hamza Qureshi | CEO / Founder / Owner (1) | nobody | Yes | The view-only person |
| ACV-0003 | Bilal Ahmed | Director (2) | Owner | Yes | The only approver; weights; disputes; HR duty |
| ACV-0004 | Omar Farooq | CTO (3) | Director | Yes | Manager of the five developers and SQA; **Window A all day** |
| ACV-0006 | Fahad Khan | Senior Backend Developer (5) | CTO | No | The scored employee in Module 6 |
| ACV-0007 | Mariam Shah | Software Developer (5) | CTO | No | The main employee in Modules 4 and 5 |
| ACV-0008 | Ali Raza | Backend Developer (5) | CTO | No | A second developer (fresh for alert counts) |
| ACV-0011 | Danish Iqbal | SQA Engineer (5) | CTO | No | The lock test; the leaver test |
| ACV-0013 | Nida Aslam | SQA Intern, 20 h a week (5) | CTO | No | The overload test |
| ACV-0009 / 0012 / 0014 | Hira Baig / Kamran Javed / Saad Mirza | Sales Executives (4) | Director | No | A person outside the CTO's line |
| ACV-0010 | Sana Malik | Finance Officer (4) | Director | Yes | A finance person |

Emails are the first name at `acevatech.com` (`omar@acevatech.com`, `bilal@acevatech.com`, `mariam@acevatech.com`,
`fahad@acevatech.com`). They all arrive in Mailpit. ACV-0002, 0005 and 0015 do not exist.

**First sign-in of a two-step person.** After the password the screen shows a QR code and "Can't scan? Enter this key:".
Copy that key into a private text file outside the project (for example
`$env:USERPROFILE\Desktop\aceva-2fa-keys.txt`, one line per Emp-ID), then type the six digits that `totp "KEY"` prints.
Later sign-ins: `totp "KEY"` again. A code that is refused is usually used already: wait for the next one (30 s).

### 2.6 Three browser windows

| Window | Browser | Keep it for |
|---|---|---|
| **A** | Chrome | ACV-0004 (Omar, CTO) all day |
| **B** | Chrome private (incognito) window | Everybody else: sign out and in as the step says |
| **C** | Microsoft Edge | A third person at the same time, or "a different device" for ACV-0007 |

### 2.7 Calling the API from the browser (for unit cases)

Open the website signed in as the person you test, press **F12**, choose **Console**. Chrome asks you to type
`allow pasting` first. Then paste this once per page load:

```js
window.api = async (method, path, body) => {
  const API = 'http://localhost:4000/api/v1';
  const me = await (await fetch(API + '/auth/me', { credentials: 'include' })).json();
  const res = await fetch(API + path, {
    method, credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return [res.status, await res.json().catch(() => null)];
};
```

Use it like `await api('GET', '/activity/online')`, which returns `[status, answer]`. Plain `GET` addresses can also be opened in
a tab, for example http://localhost:4000/api/v1/activity/online.

### 2.8 Test data and housekeeping

- Start every title you create with **`QA `** (for example `QA login page`) so test data is easy to find and ignore.
- The Module 6 hand-run (IT-31), a person leaving (IT-26) and the two-step resets cannot be undone: that is what the reset
  in 2.4 is for.
- Put every changed setting back. The alert-rule settings go back with `sql "DELETE FROM system_settings WHERE section = 'alert-rules';"`.
- Keep Mailpit open on a second monitor or tab: many Expected lines are emails. **Delete all** in Mailpit between cases to
  see clearly what a case sent.

### 2.9 Pre-flight checklist (tick before Part A)

- [ ] 3 GB free on `C:`; other heavy programs closed
- [ ] PostgreSQL and Memurai running; Mailpit open (window 1); API healthy (window 2); website open (window 3)
- [ ] Clean baseline checked (2.4): 12 people, scorecards for October only, 0 tasks
- [ ] Helpers pasted (2.3) and tried; the API console helper works (2.7)
- [ ] Two-step keys saved for ACV-0001, 0003, 0004, 0010 (after the first sign-in of each)
- [ ] Evidence folder created; bug log open (Part D)

---

# Part A: unit tests (one rule, one field, one endpoint)

Goal: prove each small piece on its own, with boundary values, before joining anything. Needs the clean baseline from 2.4
and the API console helper from 2.7. Result line for every case: `Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____`

## A0. The automated tests as a checkpoint

### UT-00 · The automated unit tests all pass

Run from the project folder (PostgreSQL must be running; each run first rebuilds the `aceva_test` database, about 30 s):

```powershell
npm run build:contracts
npm run test -w @aceva/contracts
Set-Location backend
npx vitest run src/activity
npx vitest run src/tasks
npx vitest run src/performance
npx vitest run src
Set-Location ..
```

**Expected:** every run ends with `0 failed`. Counts on 19 November 2026: contracts **37**; `src/activity` **6 files, 106
tests**; `src/tasks` **8 files, 154 tests**; `src/performance` **12 files, 195 tests**; all of `src` **39 files, 576
tests**. A higher number means tests were added later: fine. Any failure is a **High** bug: keep the red lines.

What the files prove (read a failing file's name against this list):

| Module | Files | They prove |
|---|---|---|
| M4 | `activity-time`, `activity-classify`, `alert-rules`, `activity-access`, `activity-recorder.service`, `activity-consumers.service` | Active and idle minutes (gaps, overlaps, midnight); how each request becomes a sentence; the six alert rules; who sees whom; the recorder retries and never breaks a request; the alert mail retry |
| M5 | `task-deadlines`, `task-status`, `task-workload-sizes`, `task-reminders`, `task-repeat`, `task-people`, `auto-automation`, `task-workflow.service` | Working days and holidays; the status machine; capacity checks; reminder times; repeating series; who may be assigned or review; the workflow service |
| M6 | `perf-score`, `perf-tasks`, `perf-month`, `perf-figures`, `perf-people`, `performance-data`, `core-view`, `core-approvals`, `performance-approvals.provider`, `auto-mail`, `auto-monthly`, `auto-sources` | The score, bands and weights; the four task metrics; month boundaries; who reviews and decides; the approvals items; the mails; the monthly job; the "not available" stand-ins |

Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____

---

## A1. Module 4 (activity tracking)

### UT-M4-01 · Idle after 5 minutes (real time, about 8 minutes)

1. Window B: sign in as **ACV-0007**. Stay on Home. Do not touch the mouse or keyboard from now on.
2. Window A: sign in as **ACV-0004**, open **Activity**, tab **Online now**. Mariam Shah is listed as **Active**.
3. Wait. Reload Online now at about 4 minutes and again at about 6 minutes.
4. Window B: move the mouse and click once. Reload Online now in Window A within a minute or two.

**Expected:** at 4 minutes still **Active** (under 5 minutes); at 6 minutes **Idle**; after the click **Active** again within about
a minute (the "still here" signal is sent every 60 s). The automated unit test pins the edge exactly: 4 min 59 s is active,
5 min 0 s is idle.

### UT-M4-02 · Three refused finance screens raise an alert; two do not

1. Window B: sign in as **ACV-0008** (Ali Raza, fresh: no earlier attempts). Type
   `http://localhost:3000/finance/ledger`, then `http://localhost:3000/finance/statements`. Expected on screen: "Not found" each time.
2. Window A (Omar): **Activity**, **Alerts**, reload. **Expected:** no "Repeated attempts to open finance screens" alert for Ali yet.
3. Window B: type `http://localhost:3000/finance/banking` (the third within 15 minutes).
4. Window A: reload **Alerts** within about 10 seconds.

**Expected:** one open **High** alert "Repeated attempts to open finance screens" for Ali Raza: "3 blocked attempts to open finance screens
(Ledger, Statements, Banking) within 15 minutes." Mailpit has two mails "Security alert: Repeated attempts to open finance screens
(ACV-0008)", to omar@acevatech.com and bilal@acevatech.com. A fourth attempt in the same 15 minutes does **not** raise a second alert.

### UT-M4-03 · The alert rules read their limits from the settings table

There is no settings screen yet; the limits live in `system_settings`. (Between 20:00 and 07:00 every sign-in already
raises "Login outside working hours"; this case proves the saved window is what is used.)

1. Choose a window that does **not** include the current Pakistan time (for example `02:00` to `03:00`; if it is 02:00 to
   03:00 now, use `04:00` to `05:00`) and save it:
   ```powershell
   sql @'
   INSERT INTO system_settings (section, values) VALUES ('alert-rules', '{"outsideFrom": "02:00", "outsideTo": "03:00", "largeExportRows": 5}')
   ON CONFLICT (section) DO UPDATE SET values = EXCLUDED.values, updated_at = now();
   '@
   ```
2. Window B: sign out and sign in as **ACV-0007**. Window A: reload **Alerts**. **Expected:** no new "Login outside working hours" alert for Mariam.
3. Save a window that covers the whole day: run the same command with `"outsideFrom": "00:00", "outsideTo": "23:59"`.
4. Window B: sign out and in as **ACV-0007** again. Window A: reload **Alerts**.

**Expected:** a **Low** alert "Login outside working hours: Signed in at HH:MM (Pakistan time) from Karachi, Chrome ... on Windows."
Leave `largeExportRows` at 5 for IT-08, then put the defaults back: `sql "DELETE FROM system_settings WHERE section = 'alert-rules';"`

### UT-M4-04 · The "still here" signal accepts only a yes/no (API)

Window B signed in as **ACV-0007**, F12 console, helper pasted (2.7):

| Call | Expected |
|---|---|
| `await api('POST','/activity/heartbeat',{active:true})` | `[200, {ok:true, recorded:true}]` |
| `await api('POST','/activity/heartbeat',{active:true, extra:1})` | `[400, ...]` "Validation failed", issue "Unrecognized key" |
| `await api('POST','/activity/heartbeat',{active:'yes'})` | `[400, ...]` "expected boolean" |
| `await fetch('http://localhost:4000/api/v1/activity/heartbeat',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:'{"active":true}'}).then(r=>r.status)` (no CSRF header) | `403` (code `csrf_invalid`) |
| `for (let i=0;i<10;i++) console.log((await api('POST','/activity/heartbeat',{active:true}))[1].recorded)` | The first 5 or 6 print `true`, the rest `false`: at most 6 a minute per session (the page's own signal may already have used one) |
| `await api('GET','/activity/online')` and `await api('GET','/activity/alerts')` as a developer | `[403, ...]` "You do not have access to this" |

This is the fair-use rule F1: the signal carries one yes/no and nothing else, so no screen or keystroke content can be stored.

### UT-M4-05 · Tracking tables are insert-only (database)

For each table that has rows, try to remove and to change a row. The `BEGIN` ... `ROLLBACK` wrapper makes sure nothing is lost
even if the rule were missing.

```powershell
sql "SELECT (SELECT count(*) FROM activity_events) AS events, (SELECT count(*) FROM activity_heartbeats) AS heartbeats, (SELECT count(*) FROM security_alerts) AS alerts, (SELECT count(*) FROM security_alert_checks) AS checks, (SELECT count(*) FROM activity_daily_summaries) AS summaries;"
sql "BEGIN; DELETE FROM activity_events; ROLLBACK;"
sql "BEGIN; UPDATE activity_events SET description = 'x'; ROLLBACK;"
sql "BEGIN; DELETE FROM activity_heartbeats; ROLLBACK;"
sql "BEGIN; DELETE FROM security_alerts; ROLLBACK;"
sql "BEGIN; TRUNCATE activity_events; ROLLBACK;"
```

**Expected:** each statement answers `ERROR:  Table <name> is insert-only: rows cannot be changed or removed` and then
`ROLLBACK`; the counts are unchanged afterwards. A table with 0 rows cannot show the rule (a delete of zero rows passes):
repeat for `security_alert_checks` after IT-07 and `activity_daily_summaries` after IT-11. The API has no way in either:
as ACV-0004 `await api('DELETE','/activity/events')` and `await api('POST','/activity/events',{})` both give `404`.

---

## A2. Module 5 (tasks, size and deadline)

Sign in Window A as **ACV-0004** (Omar). The checks use the real Assign sheet (**Tasks**, **Assign task**) unless they say
"console". Nothing is saved while you only look at the sheet: close it without pressing Assign. For the console cases paste
this helper after the `api` helper in Window A (it gives 18:00 Pakistan time, `n` days from today):

```js
window.day = (n) => { const x = new Date(); x.setUTCDate(x.getUTCDate() + n); x.setUTCHours(13, 0, 0, 0); return x.toISOString(); };
```

### UT-M5-01 · The size table

Window A console: `await api('GET','/settings/task-sizes')`, or `sql "SELECT size, hours, points, days FROM task_size_settings ORDER BY hours;"`.

| Size | Hours | Points | Working days |
|---|---|---|---|
| XS | 2 | 1 | 0 (the same day) |
| S | 4 | 2 | 1 |
| M | 16 | 3 | 3 |
| L | 40 | 5 | 7 |
| XL | 48 | 0 | none (must be split) |

**Expected:** exactly this table. Every role may read it (as ACV-0007 the same call answers 200). Only the Director may change a
row (no screen yet): as Omar `await api('PATCH','/settings/task-sizes/M',{})` gives `403`. (The demo screens' 12 h and 32 h are mock data; live shows the server's table.)

### UT-M5-02 · Suggested deadline: working days only, holidays skipped, 18:00

In the Assign sheet pick **Start date** and **Size**, then read the suggested **Deadline**. Weekends are Saturday and Sunday.
Public holidays in the demo calendar: 9 Nov 2026, 25 Dec 2026, 5 Feb 2027, 10 and 11 Mar 2027, 23 Mar 2027, 1 May 2027, 17 May 2027, 14 Aug 2027.

| Start date | Size | Suggested deadline (Pakistan time) | Why |
|---|---|---|---|
| Mon 23 Nov 2026 | XS | Mon 23 Nov, 18:00 | 0 days: the same day |
| Mon 23 Nov 2026 | S | Tue 24 Nov, 18:00 | 1 working day |
| Mon 23 Nov 2026 | M | Thu 26 Nov, 18:00 | 3 working days |
| Mon 23 Nov 2026 | L | Wed 2 Dec, 18:00 | 7 working days (the weekend is skipped) |
| Fri 27 Nov 2026 | S | Mon 30 Nov, 18:00 | the weekend is skipped |
| Sat 28 Nov 2026 | S | Mon 30 Nov, 18:00 | the start day itself is never counted |
| Sun 29 Nov 2026 | S | Mon 30 Nov, 18:00 | same |
| Thu 24 Dec 2026 | S | Mon 28 Dec, 18:00 | Fri 25 is a holiday, then the weekend |
| Wed 23 Dec 2026 | M | Tue 29 Dec, 18:00 | Thu 24, (Fri 25 holiday), Mon 28, Tue 29 |
| Mon 21 Dec 2026 | L | Thu 31 Dec, 18:00 | seven working days across the holiday |
| Thu 4 Feb 2027 | S | Mon 8 Feb, 18:00 | Fri 5 Feb is a holiday |
| any | XL | no suggestion | "XL tasks must be split into smaller tasks before they are assigned." |

**Expected:** every row as shown. The sheet counts with the browser's own working-day counter and the server with its own; they
must agree, so any difference is a bug. (After 24 Dec 2026 use the 2027 rows; for another date work it out by hand.)

### UT-M5-03 · Deadline checks, one rule at a time

Start date **Mon 23 Nov 2026**, size **M** (needs 3 working days), unless the row says otherwise. Change only the **Deadline**.

| Deadline / input | Expected on the sheet | Can you assign? |
|---|---|---|
| Tue 24 Nov 18:00 (1 working day) | Amber: "An M task usually needs 3 working days; you set 1. You can continue." | Yes, after confirming |
| Wed 25 Nov 18:00 (2 working days) | Amber, "...you set 2..." | Yes, after confirming |
| Thu 26 Nov 18:00 (exactly 3) | No warning | Yes |
| A day before the Start date, or any past date | Red: "A deadline can't be in the past." (and, before the start, "The deadline cannot be before the start date.") | **No** |
| Size **XL** | Red: "XL tasks must be split into smaller tasks before they are assigned." | **No** |
| Console: `api('POST','/tasks',{title:'QA todo', personal:true, size:'XL', estimatedHours:48, startDate:new Date().toISOString(), deadline:day(7)})` | `201`: an XL personal to-do is allowed (it is never scored). It is Omar's private to-do; leave it | Yes |
| A deadline more than two years after the start | Red: "A deadline can be at most two years after the start date." | **No** |

Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____ (for UT-M5-01, -02 and -03 together)

### UT-M5-04 · Weekly workload: exactly at capacity is fine, one step over warns

Use **Ali Raza** (ACV-0008, 40 h a week, no open tasks). In the Assign sheet the hours fill in from the size and can be changed.
Assign three tasks to Ali one after another and watch the sheet before pressing Assign:

| # | Title | Size | Hours | Expected |
|---|---|---|---|---|
| 1 | `QA load 1` | S | change to **24** | No warning (24 h of 40) |
| 2 | `QA load 2` | M | 16 | No warning (24 + 16 = 40 h, exactly at capacity) |
| 3 | `QA load 3` | XS | change to **0.5** | Warning: "This puts Ali Raza at 40.5 h of 40 h this week." Assign only after confirming |

Then open the **Workload** view: Ali shows 40.5 h of 40 h in red. Also check Nida Aslam (ACV-0013, an intern with 20 h a week):
a size **L** task (40 h) warns "This puts Nida Aslam at 40 h of 20 h this week."; a task of exactly 20 h does not; 20.1 h does.
**Cleanup:** cancel the three `QA load` tasks (task page, **Cancel task**, give a reason); cancelled tasks no longer count as open hours.

Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____

### UT-M5-05 · The status machine through the API

Window A (Omar) creates the task, Window B (Mariam) works it. Paste the `api` helper in both consoles. In Window A create the task:

```js
await api('POST','/tasks',{ title:'QA state machine', assignee:'ACV-0007', size:'XS', estimatedHours:2, startDate:new Date().toISOString(), deadline:day(2) })
```

Expected `[201, {...}]`: note the number (for example `TSK-0001`; below it is written `TSK-n`). Then, in the order shown:

| # | Who | Call | Expected |
|---|---|---|---|
| 1 | Mariam | `api('POST','/tasks/TSK-n/submit')` (still Assigned) | `409` `invalid_state` |
| 2 | Mariam | `api('POST','/tasks/TSK-n/start')` | `200`, status In progress |
| 3 | Mariam | `start` again | `409` `invalid_state` |
| 4 | Mariam | `api('POST','/tasks/TSK-n/submit')` | `200`, status Submitted |
| 5 | Mariam | `api('POST','/tasks/TSK-n/approve',{rating:5})` (her own task) | `403` `not_allowed` |
| 6 | Omar | `api('POST','/tasks/TSK-n/approve',{})` and `{rating:6}` and `{rating:4.5}` | `400` each (a whole rating 1 to 5 is required) |
| 7 | Omar | `api('POST','/tasks/TSK-n/rework',{})` and `{reason:'ab'}` | `400` each (a reason of at least 3 characters) |
| 8 | Omar | `api('POST','/tasks/TSK-n/rework',{reason:'Please redo the footer'})` | `200`, status Rework |
| 9 | Mariam | `submit` | `200`, status Submitted (from Rework she may submit or start) |
| 10 | Omar | `api('POST','/tasks/TSK-n/approve',{rating:5})` | `200`, status Approved |
| 11 | Omar | `approve` again | `409` `invalid_state` |
| 12 | Omar | `api('POST','/tasks/TSK-n/cancel',{reason:'QA cleanup'})` (already approved) | `409` `invalid_state` |
| 13 | Mariam | `api('POST','/tasks/TSK-9999/start')` | `404` "Task not found" |

**Rule behind it:** wrong status for everybody gives **409**; right status but the wrong person gives **403** (only 403 counts as a "blocked attempt" in
Module 4). On the task page the buttons shown must match this table: Assigned → Start work; In progress → Submit for review;
Submitted → Approve with rating, Send to rework (reviewer only); Rework → Start rework; plus Put on hold, Resume, Cancel task for the assigner. After step 10
the task page shows the History of every step with who and when.

Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____

### UT-M5-06 · Creating a task: one bad field at a time (API)

Window A (Omar), with the `api` and `day` helpers. Define `base` once, then call with one change at a time:

```js
const base = { title:'QA api', assignee:'ACV-0008', size:'M', estimatedHours:16, startDate:new Date().toISOString(), deadline:day(7) };
```

| Call | Expected |
|---|---|
| `api('POST','/tasks',{...base, title:'a'})` | `400` "Give the task a title" |
| `api('POST','/tasks',{...base, estimatedHours:0.4})` and `{...base, estimatedHours:201}` | `400` each (0.5 to 200 hours) |
| `api('POST','/tasks',{...base, surprise:1})` | `400` "Unrecognized key" |
| `api('POST','/tasks',{...base, assignee:''})` | `400` "Choose who will do this" |
| `api('POST','/tasks',{...base, assignee:'ACV-0003'})` (the Director, above Omar) and `assignee:'ACV-0004'` (himself) | Refused (an error, no task created) |
| `api('POST','/tasks',{...base, size:'XL', estimatedHours:48})` | `400`, "XL tasks must be split into smaller tasks before they are assigned." |
| `api('POST','/tasks',{...base, deadline:day(-1)})` | `400`, "A deadline can't be in the past." |
| `api('POST','/tasks',{...base, deadline:day(800)})` | `400` `deadline_too_far` |
| `api('POST','/tasks',{...base, deadline:day(1)})` (M, too short) | `409` `confirmation_required`, `warnings[0].code` is `deadline_too_short` |
| the same with `confirmWarnings:true` | `201` (the task is made: **this is the only call here that creates one**) |

**Rule behind it:** soft warnings (too short, overloaded) are enforced by the server, not only by the screen: without
`confirmWarnings:true` the answer is 409. Hard errors are never allowed.
**Cleanup for Part A:** cancel every open `QA` task so nobody carries open hours into Part B. In the console as Omar:

```js
const [, list] = await api('GET','/tasks?scope=team');
for (const t of list.filter(t => t.title.startsWith('QA') && !['approved','cancelled'].includes(t.status))) console.log(t.number, (await api('POST','/tasks/'+t.number+'/cancel',{reason:'QA cleanup'}))[0]);
```

Expected: a `200` per open QA task. (If the list uses other property names, cancel them from the task pages.)

Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____

---

## A3. Module 6 (performance and results)

### UT-M6-01 · The score formula (hand calculation and calculator)

Standard weights version 1: Quality 35, On-time 25, Completion 20, Rework 10 (lower is better, counted as 100 minus the rework
rate), Attendance 10. A metric nobody can measure is left out and its weight is shared among the measured ones; with
everything measured it is the plain weighted sum. Work each row out with a calculator, then run it in the rule calculator
(Appendix B) and compare. Expected scores were produced by the real rule code:

| Quality | On-time | Completion | Rework | Attendance | Score | Band |
|---|---|---|---|---|---|---|
| 100 | 100 | 100 | 0 | 100 | **100** | Excellent |
| 0 | 0 | 0 | 100 | 0 | **0** | Poor |
| 80 | 90 | 100 | 10 | 95 | **89** | Excellent |
| 70 | 70 | 70 | 30 | 70 | **70** | Good |
| 50 | 50 | 50 | 50 | 50 | **50** | Needs improvement |
| 66.7 | 100 | 100 | 33.3 | not available | **83.4** | Good (the Module 6 hand-check month) |
| 80 | 100 | 100 | 33.3 | not available | **88.5** | Excellent (after the dispute) |
| 100 | n/a | n/a | n/a | n/a | **100** | Only Quality measured: the other weights are shared |
| 60 | n/a | n/a | n/a | n/a | **60** | Same |
| n/a | n/a | n/a | n/a | n/a | **no score** | "No score yet" (never 0, never 100) |

Hand check of the 83.4 row: 0.35 × 66.7 + 0.25 × 100 + 0.20 × 100 + 0.10 × (100 − 33.3) = 75.0, divided by the measured weights 0.90 = 83.4.
With **version 2** weights (Quality 30, On-time 30, Completion 20, Rework 10, Attendance 10) the same two month rows give **85.2** and **89.6**.

### UT-M6-02 · Band edges (the edge belongs to the higher band)

| Score | Band |
|---|---|
| 100 and 85 | Excellent |
| 84.9 and 70 | Good |
| 69.9 and 50 | Needs improvement |
| 49.9 and 0 | Poor |

### UT-M6-03 · Rounding: one decimal, half up on an exact tie

Scores are rounded once, at the end. 44.95 becomes **45**, 83.35 becomes **83.4**, 84.95 becomes **85** (and 84.94 becomes 84.9). A
score sitting exactly on a tie must always go up, never depend on float noise. The 83.35 case is on screen in IT-28: the formula
chips add to 83.35 and the total shows 83.4.

### UT-M6-04 · Score weights: validation (Director) and the API's reasons

Window B: sign in as **ACV-0003**, **Settings**, section **Score weights**, standard set. Type in the **Quality** box:

| Typed | Expected |
|---|---|
| 29.5 | "Use whole numbers." (server code `weights_whole`) |
| 31 (others unchanged, the total is now 101) | "Weights must add up to 100%." (`weights_sum`, "now 101%") |
| 105 or a negative number | Refused (each weight is between 0 and 100; the screen may name the total instead) |
| Quality 30, On-time 30, the rest unchanged (total 100) | Accepted: **Save as new version** with a reason (saved in IT-33, not now) |

The server names the same problems when called directly (Window B console as the Director). Every call below is wrong on purpose, so **none saves anything**:

| Call (`const w = {quality:35, onTime:25, completion:20, rework:10, attendance:10}`) | Expected |
|---|---|
| `api('POST','/settings/score-weights',{kind:'standard', reason:'QA', weights:{quality:50, onTime:50}})` | `400` `weights_keys`: "The weights must be exactly: quality, onTime, completion, rework, attendance." |
| `api('POST','/settings/score-weights',{kind:'standard', reason:'QA', weights:{...w, quality:29.5}})` | `400` `weights_whole`: "Each weight is a whole number of percent." |
| `api('POST','/settings/score-weights',{kind:'standard', reason:'QA', weights:{...w, quality:36}})` | `400` `weights_sum`: "Weights must add up to 100% (now 101%)." |
| `api('POST','/settings/score-weights',{kind:'standard', reason:'QA', weights:{quality:105, onTime:0, completion:-5, rework:0, attendance:0}})` | `400` `weights_range`: "Each weight is between 0 and 100." |
| `api('POST','/settings/score-weights',{kind:'standard', reason:'a', weights:w})` | `400` "A reason is required" (at least 3 characters) |
| as the CTO (Window A) `api('POST','/settings/score-weights',{kind:'standard', reason:'QA', weights:w})` | `403`: only the Director saves weights |

Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____ (for UT-M6-01 to -04)

### UT-M6-05 · Scorecard numbers can never be edited (database)

October's scorecards already exist (2.4). Run each wrapped in `BEGIN` ... `ROLLBACK`:

```powershell
sql "BEGIN; UPDATE scorecards SET score = 99 WHERE month = '2026-10'; ROLLBACK;"
sql "BEGIN; DELETE FROM scorecards; ROLLBACK;"
sql "BEGIN; UPDATE score_weight_versions SET note = 'x'; ROLLBACK;"
sql "BEGIN; DELETE FROM score_weight_versions; ROLLBACK;"
sql "SELECT month, status, count(*) FROM scorecards GROUP BY 1,2 ORDER BY 1,2;"
```

**Expected:** `ERROR:  The numbers of a scorecard cannot be changed (only the recompute after a dispute decision may)`; `ERROR:  Scorecards are never
deleted`; and `ERROR:  Table score_weight_versions is insert-only: rows cannot be changed or removed` (twice). The last query shows the scorecards unchanged
(`2026-10` draft 10, released 1). There is no edit or delete control anywhere on the Performance screens.

### UT-M6-06 · Visibility and "nothing is invented" (API, as a developer)

Window B signed in as **ACV-0006** (Fahad), console helper:

| Call | Expected |
|---|---|
| `await api('GET','/performance/live')` | `200`; `kind` is `standard`; `score` and `band` are `null` (nothing rated yet: no number is made up); the weights add up to 100 |
| `await api('GET','/performance/live?empId=ACV-0004')` (a colleague above him) | `403` "You can only see your own results and your team's." |
| `await api('GET','/performance/team')` | `403` |
| `await api('GET','/settings/score-weights')` | `403` |
| `await api('GET','/scorecards?empId=ACV-0006')` (his own October draft) | `200` and `[]`: an employee never sees a draft |
| `await api('GET','/performance/live?empId=ACV-9999')` as the Director | `404` (unknown person) |

Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____ (for UT-M6-05 and -06)

---

**End of Part A.** Open bugs? Log them in Part D before you go on. Part B starts from the same database: nothing needs resetting.

---

# Part B: integration tests (parts working together)

Goal: prove every hand-over between two parts: screen and server, sign-in and tracking, tasks and performance, the job
runner and the mail. Each case names what it **joins**. Check three places every time it says so: **the screen**, **Mailpit**
(http://127.0.0.1:8025, or `mails`) and **the database** (`sql`). Result line for every case:
`Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____`

## B1. Module 4 (activity tracking)

### IT-01 · The website really talks to the server (live switch)

**Joins:** website, API, database. Window A: **ACV-0004**.

1. Open **Tasks**. After Part A the list shows only the `QA` tasks you made (numbers like `TSK-0001`), nothing else.
2. Stop the website (Ctrl+C in window 3). In `frontend\.env.local` take `m5` out of `NEXT_PUBLIC_LIVE_MODULES`
   (`m1,m2,m3,m4,m6,m7,m8,m9`). Start the website again and reload **Tasks**.
3. Put `m5` back and restart the website.
4. **Do this step later, from IT-35 step 4**, when real approval items exist: repeat with these lists and open **Approvals** each time:

   | `NEXT_PUBLIC_LIVE_MODULES` | Expected in Approvals |
   |---|---|
   | `m1,...,m9` (normal) | Task items and scorecard / dispute items all from the server |
   | without `m6` | Task items from the server; scorecards and disputes are demo items |
   | without `m5` | Scorecards and disputes from the server; task items are demo items, **never shown twice** |

**Expected:** step 2 shows a different, larger list of **sample tasks** (demo data) and DevTools **Network** shows no calls to
`localhost:4000/api/v1/tasks`; step 1 and step 3 show only your real tasks and the calls are made. Module 6 live needs Modules 1 to 3 and 5 live.

### IT-02 · A walk through every screen leaves no errors and no false "blocked" records

**Joins:** website, API, access rules, Module 4's recorder.

For each person, open **F12** (Network, filter **Fetch/XHR**; Console visible), sign in, and open every screen of Modules 4 to 6 they have:

| Person | Screens |
|---|---|
| ACV-0007 developer | Home, Tasks (My tasks, My to-dos), a task page, Approvals, Performance, Activity |
| ACV-0004 CTO | The above plus Activity tabs (Online now, Timeline, Reports, Alerts, My activity), Tasks views (List, Board, Calendar, Workload), Performance tabs |
| ACV-0003 Director | The same, plus Settings, Score weights |
| ACV-0001 Owner | The same, view only |

**Expected:** no request answers `5xx`; no CORS or red uncaught errors in the Console; every screen goes from loading to content (no blank
page, no endless spinner). For the **developer there is no `403` or `404` at all** on these screens (the screens must not ask for
manager-only data). Finally, as the Director open **Activity**, **Search**, action filter **Blocked**, today: there is **no**
"Tried to open Tasks / Performance (no permission)" record from this walk.

### IT-03 · Sign-in, wrong password and sign-out are recorded (Module 2 to Module 4)

**Joins:** sign-in (M2), the event outbox, the activity records, the timeline screen.

1. Window B (private): at the login page enter **ACV-0006** with a **wrong** password once. Expected: the usual "invalid" message.
2. Sign in as **ACV-0006** with the right password. Open **Tasks**, then **Activity** (only the **My activity** tab is shown).
3. Also try an Emp-ID that does not exist, `ACV-0999`, with any password.
4. Sign out from the user menu.
5. Window A (Omar): **Activity**, **Timeline**, choose **Fahad Khan** and today, then **Everything** above the list.

**Expected (step 5):** the latest is at the top, so reading from the bottom up: the failed login; the login with the device and browser ("Chrome ... on Windows"), the city
**Karachi** and the address; the screens opened (Home, Tasks, Activity); the logout, saying it was **clicked**. The
day summary on top shows first login, last logout, active and idle time. **`ACV-0999` appears nowhere** in Activity (an unknown Emp-ID belongs to
no person; Module 2 keeps it in its own `login_attempts` table). On the Director's **Search** the same records can be found by person.
Window A also: the Director's timeline of **Omar** shows his own login "with two-step login".

### IT-04 · The three ways a session ends are told apart (Module 2 to Module 4)

**Joins:** sessions (M2), "My devices", force sign-out (M4 controls), activity records.

1. **Other device.** Window B: sign in as **ACV-0007** in Chrome. Window C: sign in as **ACV-0007** in Edge. Window B: **Account**, tab **My devices**,
   sign out the Edge session. Window C: click anything: back at the login page within a moment. Window A: **Timeline**, Mariam Shah.
   Expected: a logout "**Signed out from another device**" (and the Edge sign-in raised a "new device" alert, see IT-06).
2. **Forced by an administrator.** Sign Window C out; Window B stays signed in as Mariam. Window A: **Activity**, **Online now**, the menu
   on Mariam Shah's row, **Force sign-out**, give a reason (`QA left screen unlocked`), confirm with password and code.
   Expected: toast "Mariam Shah was signed out"; Window B goes to the login page within a minute or at the next click. Sign in as ACV-0007 again and open **Activity**:
   the **Today** list shows "Signed out by ACV-0004 (Omar Farooq): QA left screen unlocked" and "Signed out by an administrator".
3. **Timed out (optional, about 31 minutes).** Sign in as ACV-0007, leave the tab open and untouched for 31 minutes (a finance screen: 11
   minutes). Expected: the browser signs itself out; the record says "Timed out after 30 minutes without activity (10 on a finance screen)", exactly **one** record for that session.

### IT-05 · Five wrong passwords lock an account, raise an alert, send two mails, then unlock (once only)

**Joins:** login limits (M2), the alert rules (M4), the mailer, account controls.

Do this **once**; five wrong passwords from this computer also slow its other sign-ins. Sign everyone out first.

1. Window B, login page: **ACV-0011** with a wrong password **five** times. Expected: attempts 1 to 4 say invalid; the fifth says the account is **locked**.
2. Enter the **right** password for ACV-0011. Expected: still "locked".
3. Window A (Omar): **Activity**, **Alerts**. Expected: a **Medium** alert "Account locked after 5 wrong passwords" for **Danish Iqbal** with an **Unlock account** button.
4. Mailpit: two mails (to omar@ and bilal@acevatech.com) about the alert.
5. Window A: **Unlock account**, confirm (password and code). Expected: "Account unlocked". ACV-0011 now signs in with the right password.

**Expected also:** the alert stays in the **Open** list after the unlock until somebody marks it checked (IT-07).

### IT-06 · A new device, and (optionally) a new city, raise alerts

**Joins:** sessions, the local city list (`GEOIP_RANGES`), the alert rules, mail.

1. Window C (Edge): sign in as **ACV-0007** (Chrome was used before). Window A: **Alerts**, reload. Expected: a **Medium** alert "Login from a new device"
   for Mariam Shah, "Signed in on a device not used before: Edge ... on Windows, Karachi". Two mails.
2. *New city (optional, 10 minutes).* Sign out of Edge. Stop the API with **Ctrl+C** (a normal stop writes the last second of activity first). In
   `backend\.env` change the line to `GEOIP_RANGES=127.0.0.0/8=Lahore`, start the API, sign in as ACV-0007 in Edge again.
   Expected: a **High** alert "Login from a new city": "Signed in from Lahore ... Usual: Karachi." Then put `Karachi` back and restart the API.

### IT-07 · Marking an alert as checked (maker-checker)

**Joins:** the alert screen, the check record, access rules.

1. Window A (Omar): in **Alerts** open the High finance alert about **Ali Raza** (from UT-M4-02). **Mark as checked**, write a note, confirm.
   Expected: it leaves **Open**; under **Checked** it shows "Checked by Omar Farooq" and your note; the button is gone.
2. Window B: sign in as **ACV-0001** (Owner), **Activity**, **Alerts**. Expected: "View only. To be checked by ..." and **no** Mark as checked button;
   **Online now** says "View only. The Director and the CTO sign people out or lock accounts, for people below them", with no Force sign-out or Lock account in the row menu.
3. `sql "SELECT count(*) FROM security_alert_checks;"` now shows 1; `sql "BEGIN; DELETE FROM security_alert_checks; ROLLBACK;"` is refused ("insert-only").

(The rule "an alert about you is checked by someone else" is shown in IT-08.)

### IT-08 · Search, old and new values, export logging and the large-export alert

**Joins:** the organisation module (M1) writing changes, the audit log, activity search and export, alert rules, mail.

Make sure the limit is 5 rows (UT-M4-03 step 1 saved `largeExportRows: 5`; save it again if you deleted it).

1. Window B: sign in as **ACV-0003** (Director). **Org and access**, tab **Departments and offices**, **Change head** on **Human Resources**:
   choose Omar Farooq, give a reason, save.
2. **Activity**, **Search**, Module filter **Any module**, today. Expected: many rows (everybody's sign-ins and screens from the cases so far: well over 5).
3. **Export**, choose Excel. Reload. Expected: the search shows "Exported N rows of Activity search results (XLSX)" with N of at least 5, and **Alerts**
   shows a Medium "Large export of employee data" about the Director with the text "**This alert is about you, so the CTO checks it**" instead of a button.
4. Module filter **Org**. Expected: a row "Changed department dep-hr" with the change "**Head: ACV-0003 → ACV-0004**".
5. Click **Export** once more within the same hour. Expected: the export is recorded but there is **no second alert and no second mail** (one per person, kind of data and hour).
6. Window A (Omar): **Alerts**: the Director's alert has **Mark as checked**; check it.
7. **Put things back:** Window B, **Change head** on Human Resources back to **Bilal Ahmed** (with a reason), and
   `sql "DELETE FROM system_settings WHERE section = 'alert-rules';"`

### IT-09 · Salary, bank and CNIC views are recorded without the values (Module 3 to Module 4)

**Joins:** people profiles and the confirm-again step (M3), the recorder, the "many salary records" rule.

1. Window B: **ACV-0003**. **People**, open **Mariam Shah**, and reveal her salary, bank account and CNIC (confirm with password and code when asked).
2. **Activity**, **Search**, Module **People**. Expected: one record per reveal, marked as a sensitive view, naming Mariam (`ACV-0007`) and the kind of data. **No amount, account or CNIC number anywhere on screen.**
3. `sql "SELECT action, module, target, description, details::text FROM activity_events WHERE action = 'sensitive_view' ORDER BY occurred_at DESC LIMIT 5;"`
   Expected: five or fewer rows, and no salary figure, account number or CNIC in any column.
4. Within one hour reveal the salary of **five different people** other than yourself (Fahad, Ali, Danish, Nida, Mariam).
   Expected: an alert about the Director for opening many salary records (Medium), mailed to the CTO and Director:
   `sql "SELECT kind, severity FROM security_alerts ORDER BY occurred_at DESC LIMIT 5;"` includes `salary_views | medium`.
   Showing yourself your own salary is recorded but never counts toward it.

### IT-10 · A mail server that is down never holds up sign-in or alerts

**Joins:** the alert pipeline, the retrying mailer, Mailpit.

1. Stop Mailpit (Ctrl+C in window 1).
2. Window B: sign in as **ACV-0011** and open the three finance addresses from UT-M4-02. Window A: **Alerts**, reload.
3. Start Mailpit again (`mailpit`). Wait up to about two minutes.

**Expected:** step 2: the High alert is on screen straight away; every sign-in stays quick (no waiting 10 to 15 seconds for the mail server); the API window may log
a mail error and retry. Step 3: the two alert mails arrive in Mailpit on their own (retries after about 10 s, 30 s, 2 minutes). Nothing is lost, and no alert is duplicated.

### IT-11 · The nightly summary (a next-morning check)

**Joins:** the job runner, sessions and heartbeats, the Module 5 "tasks touched" hook, the Reports screen.

1. After a day of testing, with the API running past **00:15 Pakistan time** (or start it the next morning: it catches up the last 7 days), run
   `sql "SELECT day, count(*) AS people FROM activity_daily_summaries GROUP BY 1 ORDER BY 1;"`
2. Window A (Omar): **Activity**, **Reports**, pick that day.
3. `sql "BEGIN; DELETE FROM activity_daily_summaries; ROLLBACK;"`

**Expected:** one row per finished day with activity, and `people` equal to the people who signed in that day. Reports show each person's first login,
last logout, active and idle hours, actions and **tasks touched** (Mariam: the number of different tasks she acted on that day, from the Module 5 tables). "Attendance
check-in" is empty (the Module 7 link is deferred, not a bug). A summary is built once and never changed: step 3 is refused ("insert-only").

---

## B2. Module 5 (tasks, size and deadline)

Window A stays **ACV-0004** (Omar). Window B is Mariam Shah (**ACV-0007**) unless a step says otherwise. Empty Mailpit (**Delete all**) before IT-13.
Task numbers are written `TSK-n`; use the numbers your screen shows.

### IT-12 · Assigning goes only down the reporting line (Module 1 to Module 5)

**Joins:** the organisation line (M1), permissions, the Assign sheet, the task list.

1. Window A, **Tasks**, **Assign task**, open **Assign to**. Expected: only **Fahad Khan, Mariam Shah, Ali Raza, Danish Iqbal, Nida Aslam**: not the Director, not Sales, not Omar himself.
   The views **My tasks, List, Board, Calendar, Workload** are there.
2. Window B: sign in as **ACV-0003** (Director), **Assign task**. Expected: everyone below him: Omar Farooq, the five developers and SQA, the three Sales people, Sana Malik; not himself, not Hamza.
3. Window B: sign in as **ACV-0007**. Expected: **no Assign task button** and no Workload view. Then as **ACV-0001** (Owner): tasks are listed, **no Assign task button**.
4. *The list follows the organisation.* Window B as the Director: **Org and access**, move **Mariam Shah** to report to the Director. Window A reload the Assign sheet. Expected:
   Mariam is **gone** from Omar's list and **present** in the Director's. Move her back under Omar and check Omar's list again.

### IT-13 · A task from assignment to approval, with every mail (the main flow)

**Joins:** sheet, size table, task workflow, approvals inbox, task history, the mailer, projects.

1. Window A: **Assign task**. Title `QA login page`, assign to **Mariam Shah**, project **Northwind Studio website**, size **M** (the first time the sheet opens
   in a session it shows a skeleton while it reads the size table and holidays; then hours fill in as **16** and the deadline as three working days ahead at 18:00), two
   checklist lines `Agree the details` and `Build it`, **Assign**.
   Expected: it is in the list as `TSK-n`, status **Assigned**, **3 pts**. Mailpit: "New task TSK-n: QA login page" to mariam@acevatech.com.
2. Window B: **Tasks**. Expected: the task is in **My tasks**. Open it: **Start work**, then tick the two steps. Status **In progress**.
3. Window B: **Submit for review**. Expected: status **Submitted**; Mailpit "Waiting for your review: TSK-n" to omar@acevatech.com; Mariam has **no Approve button** on her own task.
4. Window A: **Approvals**. Expected: the task waits as a review with a rating prompt. Choose **4 stars**, approve. Expected: status **Approved**; Mailpit "Approved: TSK-n" to Mariam with the rating.
   Open the task: **History** lists every step with who and when, and the review. (To approve with a comment use **Approve with rating** on the task page: its **Comment (optional)** box is the only place for it.)
5. Database:
   ```powershell
   sql "SELECT number, title, status, points, deadline, original_deadline FROM tasks ORDER BY number;"
   sql "SELECT t.number, r.decision, r.rating FROM task_reviews r JOIN tasks t ON t.id = r.task_id ORDER BY r.created_at;"
   ```
   Expected: the task shows `approved`, `points` 3, and a review row `approved | 4`. No mail went to the person who did the action.

### IT-14 · Rework, and who may (not) review

**Joins:** review rules, roles, the mailer.

1. Window A: assign `QA reports` (size **S**) to Mariam. Assign a third task `QA spare` (size **S**) for IT-15 to IT-17. Window B: **Start work** and **Submit for review** on `QA reports`.
2. Before Omar acts: Window C (Edge) or Window B after signing in as **ACV-0003** (Director): open `QA reports`.
   Expected: he sees it but has **no Approve or Send to rework** button (the reviewer is Omar, who assigned it). Then **ACV-0001** (Owner): he sees it, with **no comment box, no Attach file and no action
   buttons** (view only).
3. Window A: **Send to rework**, give a reason. Expected: status Rework; Mailpit "Sent back for rework" to Mariam. Window B: the task says "Sent back for rework" with the reason and a **Start rework** button.
   **Leave it in Rework** for IT-21.

### IT-15 · Extension requests: the original deadline is kept

**Joins:** extension rules, the approvals inbox, the history, the mailer.

1. Window B: open `QA spare`, **Start work**, **Request more time**: a date three days later and a reason, send. Expected: the button now reads **Extension requested** (no second request while one waits).
2. Window A: open `QA spare`. Expected: an "Extension requested" card with **Approve** and **Reject**; the same item in **Approvals** (type "Extension"). Mariam has no Approve on her own request.
   **Approve**. Expected: the deadline is the new date and the **original deadline is still shown** next to it; Mailpit "Extension approved: TSK-n" to Mariam.
3. `sql "SELECT number, deadline, original_deadline, extensions_count FROM tasks WHERE title = 'QA spare';"` Expected: `deadline` is the new date, `original_deadline` unchanged, `extensions_count` 1.
4. Window B: request more time again (another date); Window A: **Reject** it. A reason of at least 3 characters is required to turn a request down (without one the screen refuses). Expected: the deadline stays; Mariam is told; she may ask again.
5. `sql "BEGIN; DELETE FROM task_extensions; ROLLBACK;"` is refused (decided requests are never deleted).

### IT-16 · Comments, @mentions and files (Module 3 storage)

**Joins:** comments, the mention rules, the file store, the mailer, the download record.

1. Window B on `QA spare`: comment `@ACV-0004 can you look at the colours?` and **Attach file** with a small PDF or PNG.
   Expected: the mention is highlighted; the file is listed; clicking it downloads the **same** file (compare with `Get-FileHash`). Mailpit: "Mariam Shah mentioned you on TSK-n" to omar@acevatech.com within seconds.
2. Comment `@Fahad please look` and `@ACV-0007 note to self`. Expected: **no mail** to fahad@ (he cannot see the task) and none to Mariam herself (never the writer).
3. Refusals: attach a text file renamed to `.pdf` (for example `Set-Content "$env:TEMP\fake.pdf" 'not a pdf'`), a `.exe`, and a PDF larger than **10 MB**.
   Expected: each refused with a clear message (only PDF, PNG, JPEG and .docx up to 10 MB; the type is checked by content, not by name).
4. Window B as **ACV-0003**, **Activity**, **Search**, action **Download**: the attachment download is recorded.

### IT-17 · Manager controls: change the deadline, hold, resume, cancel

**Joins:** the assigner's powers, the history, audit, the mailer.

1. Window A on `QA spare`: **Change deadline** without a reason. Expected: refused (a reason is required). With a reason: the new deadline shows, "original" keeps the first date, and **History** has a line with both dates and the reason.
2. **Put on hold** with a reason: status **On hold**; Mailpit "Put on hold: ...". **Resume**: back to **In progress**. Then **Cancel task** with a reason: status **Cancelled**; Mailpit "Cancelled: ...". A cancelled task has no more actions.
3. Window B: Mariam has no Put on hold, Cancel or Change deadline on her own task.

### IT-18 · Personal to-dos are private (Module 5 and Module 4)

**Joins:** task visibility, the activity recorder, mail.

1. Window B (Mariam): **My tasks**, **My to-dos**, add `QA buy a charger`, tick it done. Expected: done at once, **no review, no rating, no mail**.
2. Window A console: `await api('GET','/tasks?scope=all&includePersonal=true')`. Expected: **no task numbered `TODO-...`**. Same for the Director and the Owner. Only Mariam's own list shows it.
3. `sql "SELECT description, target FROM activity_events WHERE description ILIKE '%personal to-do%' ORDER BY occurred_at DESC LIMIT 5;"` and
   `sql "SELECT count(*) FROM activity_events WHERE description ILIKE '%charger%';"`
   Expected: records say "a personal to-do" with an **empty target**; the second query returns `0` (the title never reaches the activity log).

### IT-19 · Reminders run by the job runner (about 10 minutes)

**Joins:** the scheduled-job runner (checks every 30 s), task events, the mailer, the red "Overdue" flag.

1. Window A: assign Mariam a size **XS** task `QA reminder due`, Start date today, **Deadline 5 minutes from now**. Do not start it.
2. Assign another XS task `QA reminder 24h` with the **Deadline 24 hours and 3 minutes from now**.
3. Wait. Watch Mailpit and the list.
4. `sql "SELECT dedupe_key, run_at, status FROM scheduled_jobs WHERE type = 'task.reminder' ORDER BY run_at;"`
5. Put `QA reminder 24h` **on hold**, then run the query again.

**Expected:** about five minutes in, Mailpit has "Due now: TSK-n" for the first task to mariam@ and the list shows it red with **Overdue**; the second task
gets "Due in 24 hours: TSK-n" within about three minutes; the query shows pending reminder jobs for the tasks; after the hold the pending reminder rows of that task are
gone (a held, handed-in, approved or cancelled task has no reminders; resuming arms them again). A reminder whose job runs more than 2 hours late is dropped, never sent late.
The daily "Overdue:" mail goes out at **09:00 Pakistan time** the next morning to Mariam and Omar: check it then.

### IT-20 · A repeating task (the series)

**Joins:** the repeat rule, the job runner, the history.

1. Window A: assign Mariam a size **S** task `QA weekly report` with **Repeat: every week** on Monday (or any day) and a stop date three months ahead.
   Expected: the task page says it repeats weekly until that date and shows **Stop repeating**.
2. `sql "SELECT every, active, last_occurrence_on FROM task_repeat_rules;"` Expected: one row, `active` true.
   `sql "SELECT dedupe_key, run_at, status FROM scheduled_jobs WHERE type = 'task.repeat';"` Expected: one pending job `task.repeat:<id>:<next Monday>` due at 00:05 Pakistan time (19:05 the evening before in UTC).
3. **Stop repeating** with a reason. Expected: "This task will not repeat any more"; the two queries now show `active = false` and no pending job.

### IT-21 · A stand-in becomes the reviewer (Module 1 to Module 5)

**Joins:** stand-ins (M1), review routing, the approvals inbox.

1. Window A: **Org and access**, tab **Stand-ins**, **I'm away: add a stand-in**: the Director, from today to the day after tomorrow.
2. Window B (Mariam): open `QA reports` (in Rework from IT-14), **Start rework**, **Submit for review**.
3. Window B as the Director: `QA reports` now has **Approve with rating**, and it is in the Director's **Approvals**. Window A: Omar **no longer** has the button.
4. Window A: end the away period (the **Stand-ins** list). Reload. Expected: the review is Omar's again. Then approve it as Omar (3 stars) to finish.

### IT-22 · List, Board, Calendar and Workload show the same data

**Joins:** the list filters, the views, the API, the database.

With at least six tasks in different states (after IT-13 to IT-21):

1. **List**: set each filter in turn (assignee, status, priority, size, project, due range). **Board**: the columns are the statuses. **Calendar**: each open task sits on its deadline day. **Workload**: one bar per person.
2. Compare with the database: `sql "SELECT status, count(*) FROM tasks WHERE personal = false GROUP BY 1 ORDER BY 1;"`
   and `sql "SELECT e.emp_id, sum(t.estimated_hours) AS open_hours FROM tasks t JOIN employees e ON e.id = t.assignee_id WHERE t.personal = false AND t.status NOT IN ('approved','cancelled') GROUP BY 1 ORDER BY 1;"`

**Expected:** the List with **All statuses** shows every task (the approved and cancelled ones closed in the last 90 days included); each filter shows exactly the matching rows; Board and List agree; the Workload bars equal the open hours of the second query
(Mariam's hours include `QA reports`, `QA reminder...` and `QA weekly report`); **My tasks** is sorted by deadline, nearest first.

### IT-23 · A holiday added in Attendance changes the task deadlines (Module 7 to Module 5)

**Joins:** the shared holiday calendar, the deadline rule, permissions. (Use a date in the future; this case uses Thursday 3 December 2026.)

1. Window B as the Director, console: `await api('POST','/holidays',{date:'2026-12-03', name:'QA test holiday', reason:'QA test of the shared calendar'})` Expected: `201`. A CTO or a developer doing the same gets `403`.
2. Window A: reload **Tasks**, **Assign task**, Start date **Wed 2 Dec 2026**, size **S**. Expected: the suggested deadline is **Fri 4 Dec, 18:00** (normally Thu 3 Dec: the holiday is skipped).
   `await api('GET','/holidays?year=2026')` lists it for every role.
3. Archive it: `sql "SELECT id FROM holidays WHERE name = 'QA test holiday';"`, then in Window B `await api('POST','/holidays/<that id>/archive',{reason:'QA test finished'})`. Expected: `200`; reload the sheet: the suggestion is **Thu 3 Dec** again;
   `sql "SELECT date, name, archived_at IS NOT NULL AS archived FROM holidays WHERE name = 'QA test holiday';"` shows one **archived** row (holidays are archived, never deleted).

### IT-24 · Every task action is recorded in Activity, in plain words (Module 5 to Module 4)

**Joins:** the global recorder, the audit log, activity search, the "tasks touched" source.

1. Window B as the Director: **Activity**, **Search**, Module **Tasks**, today.
2. `sql "SELECT action, count(*) FROM activity_events WHERE module = 'Tasks' GROUP BY 1 ORDER BY 2 DESC;"`

**Expected:** a sentence for every action you did in IT-13 to IT-21 (create or assign, start, submit, approve, rework, comment, upload, download, hold, cancel, extension), each naming the task number
and the person, in time order ("Approved TSK-n in Tasks" style). Counts roughly match what you did. Open the record of the **deadline change** in IT-17: it shows the **old and new deadline** (and, for
the reasons, only the words; amounts and bodies are never copied). Personal to-do records name no task (IT-18).

### IT-25 · The task rules hold in the database itself

**Joins:** the migration's triggers and constraints (use these after the flows above made real rows). Every statement is wrapped so nothing changes.

```powershell
sql "BEGIN; UPDATE task_reviews SET rating = 1; ROLLBACK;"
sql "BEGIN; DELETE FROM task_history; ROLLBACK;"
sql "BEGIN; UPDATE tasks SET original_deadline = now(); ROLLBACK;"
sql "BEGIN; UPDATE tasks SET points = 99; ROLLBACK;"
sql "BEGIN; UPDATE tasks SET size = 'XL' WHERE personal = false; ROLLBACK;"
sql "BEGIN; DELETE FROM task_extensions; ROLLBACK;"
sql "SELECT count(*) AS size_changes FROM task_size_setting_changes;"
sql "SELECT number, status, points, original_deadline FROM tasks ORDER BY number;"
```

**Expected:** every wrapped statement ends in an `ERROR` (the first two say "... is insert-only: rows cannot be changed or removed"; the others come from the task triggers and checks: the first deadline,
the points, "XL only for a personal to-do", and decided extensions never deleted; the exact words may differ) followed by `ROLLBACK`; `size_changes` is `0` (the size table was never changed); the last query is
unchanged from before.

---

## B3. Module 6 (performance and results)

Window A stays **ACV-0004** (Omar, the CTO and the reviewer of the developers). Window B is whoever the step names. **Mailpit must be
running before the API starts**: the reviewer's "drafts are waiting" mail is sent once, directly, by the monthly job.
The months: **2026-10** (just closed) and **2026-11** (current).

### IT-27 · The first run of the monthly job makes October's scorecards and invents nothing

**Joins:** the job runner, the scorecard calculator, reviewer routing, the mailer, the employee and Director screens.

1. `sql "SELECT e.emp_id, s.month, s.kind, s.status, s.score, s.band, s.task_count AS tasks, w.version_no AS weights_v FROM scorecards s JOIN employees e ON e.id = s.employee_id JOIN score_weight_versions w ON w.id = s.weights_version_id ORDER BY s.month, e.emp_id;"`
   **Expected:** **11 rows**, all `2026-10`: everyone except **ACV-0001** (the Owner is not scored). **ACV-0003** (the Director) is `released`, the other ten `draft`. **ACV-0009, 0012, 0014** are `sales`, the rest `standard`. `score` and `band` are
   **empty for everybody** (no task fell in October, and a score is never made up); `tasks` 0; `weights_v` 1.
2. `sql "SELECT dedupe_key, status, attempts, run_at FROM scheduled_jobs WHERE type = 'scorecard.monthly' ORDER BY dedupe_key;"`
   **Expected:** `scorecard.monthly:2026-10` `succeeded` with 1 attempt; `scorecard.monthly:2026-11` `pending`, due **00:10 on 1 December in Pakistan** (`2026-12-01 00:10:00+05`).
3. Mailpit. **Expected, three mails:** "5 draft scorecards to review: October 2026" to **omar@** (his five developers); the same subject to **bilal@** (the CTO, Sales and Finance); and
   "Your October 2026 scorecard is ready" to **bilal@** (the Director's own, released by the system). Open one: it names the month, links to the website, and **holds no score**.
4. Window B: sign in as **ACV-0006** (Fahad), **Performance**. **Expected:** only the tabs **My performance** and **Disputes** (no Team, no Review queue); an empty dial with **No score yet**; the tiles Quality, On-time, Completion and Rework say
   **Not available yet**; Attendance says "Not available yet" and "Attendance arrives with the Attendance module"; "Latest scorecard" says **No scorecard yet** (his October draft exists, but an employee never sees a draft).
   Open http://localhost:4000/api/v1/scorecards?empId=ACV-0006: expected `[]`.
5. Window B: sign in as **ACV-0003** (Director), **Performance**. **Expected:** "October 2026 scorecard, Released ... automatically (nobody above reviews work)", "No score yet", an **Acknowledge** button and **no** "Dispute a rating" button.

### IT-28 · Rated work reaches the live figures at once (Module 5 to Module 6)

**Joins:** the task workflow and review records (M5), the calculator, the live view.

1. Window A: **Assign task**: three tasks for **Fahad Khan** (ACV-0006), size **S**: `QA M6 A`, `QA M6 B`, `QA M6 C`. Keep the suggested deadline (the next working day, 18:00): **the deadline decides the month a task counts in**,
   so these steps need it to fall in the current month. On the last working day of a month set a deadline a few hours from now and confirm the "too short" warning.
2. Window B (Fahad): for each of the three, **Start work**, then **Submit for review**.
3. Window A: open `QA M6 C`, **Send to rework** with the reason `Please redo the footer`. Window B: on that task **Start rework**, then **Submit for review** again.
4. Window A: **Approvals**. Approve `QA M6 A` with **4 stars**, `QA M6 B` with **4 stars**, `QA M6 C` with **2 stars**.
5. Window B (Fahad): **Performance**, **My performance**.

**Expected:** the dial shows **83**, band **Good**, "Standard v1 weights" and "Small sample: under 5 tasks". **Quality 66.7, On-time 100, Completion 100, Rework 33.3** (lower is better), Attendance "Not available yet".
The formula line uses the four measured metrics only: 0.35 × 66.7 + 0.25 × 100 + 0.20 × 100 + 0.10 × (100 − 33.3) = 75.0, divided by the measured weights 0.90 = **83.4**. The chips show each metric's points to two decimals
(25.94 + 27.78 + 22.22 + 7.41 = 83.35) and the total rounded to one decimal (**83.4**), as the note beside the total says. "Workload right now: 0 h". This is the live figure, available **before** any monthly job.

### IT-29 · What counts toward a month and what does not

**Joins:** task data and the calculator's counting rules. Use **Ali Raza** (ACV-0008). Before this case Ali has only cancelled `QA` tasks.

1. *Cancelled tasks do not count.* Window A: open Ali's profile in **Performance**, **Team**, **Ali Raza**. **Expected:** no score and 0 tasks counted (his cancelled QA tasks do not count).
2. *Personal to-dos never count.* Mariam's `QA buy a charger` (IT-18) is in no scorecard figure.
3. *A task counts in the month of its deadline.* Window A: assign Ali `QA next month` (size S) with a **deadline in December**; Ali starts and submits it; Omar approves with 5 stars.
   **Expected:** Ali's **November** live view is unchanged (still no score): the task counts in December.
4. *A late extension request cannot rescue a late task (optional, 15 minutes).* Window A: assign Ali an **XS** task `QA late extension`, **Deadline 5 minutes from now**. Wait until it is past. Window B (Ali): **Request more time** (allowed after the deadline; it is marked late).
   Window A: approve the extension. Window B: **Start work**, **Submit for review**. Window A: approve with **5 stars**.
   **Expected:** Ali's live view now shows **1 task counted**, Quality 100, **On-time 0** (judged against the deadline in force when the late request was made), Completion 100, Rework 0, score **72.2**, band **Good**, small sample.
   (0.35 × 100 + 0.25 × 0 + 0.20 × 100 + 0.10 × (100 − 0) = 65.0, divided by 0.90 = 72.2.)

### IT-30 · Run the current month by hand (cannot be undone)

**Joins:** the job runner, the calculator, the snapshot of tasks, the mailer. **Do this once.** The month's job is used up and a scorecard is never deleted; the only way back is the reset in 2.4.

1. `sql "UPDATE scheduled_jobs SET run_at = now() WHERE type = 'scorecard.monthly' AND dedupe_key = 'scorecard.monthly:' || to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM');"`
   **Expected:** `UPDATE 1`.
2. Within about 30 seconds run the IT-27 step 1 query again.
   **Expected:** **11 more rows** for `2026-11`. **Fahad (ACV-0006): `draft`, score `83.4`, band `good`, tasks `3`.** The Director's is `released`. Anyone with approved tasks due this month has a score worked out from those tasks (Mariam, Ali if you did IT-29 step 4: 72.2); everyone
   with none has no score. Mailpit has the same three kinds of mail for the new month. `scorecard.monthly:2026-11` is now `succeeded`.
3. Open **Ali Raza's** November scorecard later (IT-31): his cancelled QA tasks are listed, marked **not counted**.

### IT-31 · The reviewer: team table, remark, release

**Joins:** reviewer routing (M1 line), the scorecard screens, the approvals inbox, the mailer.

1. Window A (Omar): **Performance**, tab **Team**. **Expected:** Ali Raza, Danish Iqbal, Fahad Khan, Mariam Shah and Nida Aslam **in name order**; nobody from Sales or Finance; **no rank anywhere**; the **This month** column header cannot be sorted. Fahad's row shows 83, Good, "small sample".
2. Click **Fahad's row**. **Expected:** "November 2026 scorecard", status **Draft**, "Standard v1 weights", the dial 83 (Good), the formula, the **Tasks counted** table with the three tasks (4, 4 and 2 stars, a **Rework** badge on the third),
   the small-sample note, and a **History** saying "Draft created by the system" and "Waiting for the reviewer to release". A **Release** button and a **Reviewer remark** box, but nothing on the page edits a number.
3. Type the remark `Good month. Please keep the checklists up to date.`, **Save remark**. **Expected:** "Remark saved" and a "Reviewer remark added" line in the History. Typing `ok` leaves **Save remark**, **Save and release** and **Release** disabled with "At least 3 characters."
4. Window B: sign in as **ACV-0003**, open Fahad's November scorecard (**Performance**, **Team**, Fahad Khan). **Expected:** "View only. Omar Farooq releases it": no Release button and no remark box (the Director reviews the CTO, Sales and Finance, not the developers).
5. Window A: **Approvals**. **Expected:** scorecard items ("October 2026 scorecard, no score yet" for each developer, "November 2026 scorecard, 83 (Good)" for Fahad) with **Release** and **Add remark, keep draft**. On **Ali Raza's October** item press **Add remark, keep draft**, write `Nothing to score in October`, confirm.
   **Expected:** "Remark added, the scorecard stays a draft"; the item stays. Press **Release** on it: "Scorecard released", and it leaves the inbox.
6. Fahad's November scorecard: press **Release**. **Expected:** "Scorecard released", status **Released**, History "Released to the employee" by Omar Farooq. Mailpit: "Your November 2026 scorecard is ready" to **fahad@**, with a link and **no score**.
7. Window A: **Performance**, **My performance**, "All my scorecards". **Expected:** none yet: Omar's own November scorecard is a draft waiting for the Director, and nobody sees their own draft.

### IT-32 · The employee acknowledges and disputes a rating

**Joins:** release state, disputes, the decider rule, the mailer.

1. Window B: sign in as **ACV-0006** (Fahad), **Performance**, **My performance**. **Expected:** "Latest scorecard": "November 2026 scorecard, Released ... by Omar Farooq", the dial 83 (Good), "3 tasks counted", Omar's remark in quotes, and the buttons **Acknowledge**, **Dispute a rating**, **Open scorecard**.
2. **Acknowledge**, comment `Thank you, noted.`, confirm. **Expected:** "Scorecard acknowledged"; status **Acknowledged**; "Your comment: Thank you, noted." shows.
3. **Dispute a rating**: choose `QA M6 C` (2 stars). First give a too-short reason (`too low`): **Expected:** refused (the screen asks for at least 20 characters). Then `The footer was redone the same day you asked, so 2 stars is too low.` and **Send dispute**.
   **Expected:** "Dispute sent". Open the scorecard: the row of that task shows **Disputed** instead of a Dispute button, so it cannot be disputed twice while open. Mailpit: "Rating disputed: TSK-n" to **bilal@acevatech.com**.
   **The decider is the Director, not the CTO** (the level above the person who gave the rating).
4. Window A (Omar): **Performance**, tab **Disputes**. **Expected:** he sees the dispute (he is above Fahad) but has **no Decide button**: he gave the rating.

### IT-33 · New weights: old scorecards keep theirs

**Joins:** the weights versions, scorecards, the live view, audit.

1. Window A (Omar): **Settings**, **Score weights**. **Expected:** the weights and the **Version history** are readable (Standard v1, sales v1, by "System"); the fields are disabled and there is **no save button**.
2. Window B: sign in as **ACV-0003**, **Settings**, **Score weights**, the standard set. Set **Quality 30**, **On-time 30** (Completion 20, Rework 10, Attendance 10) and press **Save as new version** with the reason `Deadlines matter more`.
   **Expected:** "New weights version saved"; the history lists **Standard v2** first, `30 / 30 / 20 / 10 / 10`, by Bilal Ahmed, and **Standard v1** is still there, `35 / 25 / 20 / 10 / 10`, by System.
3. `sql "SELECT occurred_at, action, target_id FROM audit_log WHERE action LIKE 'scorecard.%' OR action LIKE 'settings.score_weights%' ORDER BY occurred_at;"` **Expected:** `scorecard.remark`, `scorecard.released`, `scorecard.acknowledged`,
   `scorecard.dispute.raised` and `settings.score_weights.created`, in time order.
4. Open Fahad's November scorecard as the Director. **Expected:** still **Standard v1 weights** and 83: an old scorecard keeps the weights it was made with. Fahad's own **My performance** (live, this month so far) now says **Standard v2 weights** and shows **85** (85.2).
   His live view carries only the weights themselves, **not** who saved the version or the Director's reason (those are only in Settings).

### IT-34 · The Director decides the dispute: change the rating

**Joins:** disputes, the recompute with the scorecard's own weights, task reviews, the mailer, the audit trail.

1. Window B (Director): **Performance**, tab **Disputes**, the dispute of `QA M6 C`, **Decide**. Choose **Change rating**, new rating **4 stars**, decision `You are right: it was redone the same day.`, **Save decision**.
   **Expected:** "Rating changed; the scorecard was recalculated". The dispute shows the badge "Rating changed"; the scorecard card shows "Changed to 4★" and "Score recalculated: 83.4 to 88.5".
2. Open Fahad's November scorecard. **Expected:** the dial **89** (88.5), band **Excellent**; the third task shows 4 stars and "was 2 stars (changed after a dispute)"; "Recalculated once after a rating dispute was decided"; the card "Disputes on this scorecard" shows the decision and the two scores;
   the weights are still **Standard v1** (with Standard v2 it would have been 89.6). Mailpit: "Rating changed: TSK-n" to **fahad@**. The task page of `QA M6 C` shows 4 stars (the old review is kept).
3. `sql "SELECT e.emp_id, t.number, d.rating_at_raise AS was, d.new_rating AS now, d.status, d.score_before, d.score_after FROM rating_disputes d JOIN employees e ON e.id = d.employee_id JOIN tasks t ON t.id = d.task_id ORDER BY d.created_at;"`
   **Expected:** `was` 2, `now` 4, `status` changed, `score_before` 83.4, `score_after` 88.5.
4. `sql "SELECT month, count(*) AS scorecards, max(recompute_count) AS recomputes FROM scorecards GROUP BY month ORDER BY month;"` **Expected:** `2026-10` 0 recomputes, `2026-11` 1. And
   `sql "BEGIN; UPDATE scorecards SET score = 99 WHERE month = to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM'); ROLLBACK;"` is refused ("The numbers of a scorecard cannot be changed ...").

### IT-35 · Keep a rating, and the dispute rules

**Joins:** the approvals inbox (shared with Module 5), disputes.

1. Window B (Fahad): open the scorecard, press **Dispute** on the row of `QA M6 B` (4 stars) with another reason of at least 20 characters.
2. Window B as the Director: **Approvals**. **Expected:** the item "Rating dispute: QA M6 B (4 stars)". Press **Keep rating** and give a reason. **Expected:** "Rating kept"; the dispute shows "Rating kept"; the scorecard still reads **88.5** (nothing recalculated).
3. **Rules to check:** a task with an open dispute shows **Disputed**, not a Dispute button; a decided task may be disputed again; a task that was never rated (still submitted) has no Dispute button; nobody can decide their own dispute; the Director's own scorecard has no Dispute button (IT-27 step 5).
4. Now repeat the table of IT-01 step 4 (the three `NEXT_PUBLIC_LIVE_MODULES` lists): **Approvals** must follow it, and nothing may appear twice.

### IT-36 · Who sees whose results (Module 6 visibility)

**Joins:** the reporting line, scope rules, the blocked-attempt record (Module 4).

1. Window A (Omar): open http://localhost:4000/api/v1/performance/live?empId=ACV-0009. **Expected:** `403` (Sales is not in the CTO's line).
2. Window B (Director): **Performance**, **Team**: everyone below him in name order. Open **Hira Baig** (Sales). **Expected:** "Sales figures arrive with the Sales module. Until then there are no sales numbers here and no sales score." and no score; he is her reviewer, so **Approvals** lists her draft with **Release**.
3. Window B: sign in as **ACV-0001** (Owner), **Performance**, **Team**: all **eleven** people, in name order. Open Fahad's scorecard and Bilal's. **Expected:** view only: no Release button and no remark box; Bilal's says "Released automatically".
4. **No ranking:** in every team table the order is by name, not by score, even though one person has the highest score.
5. *A scorecard you may not see is "not found" and is logged.* `sql "SELECT s.id FROM scorecards s JOIN employees e ON e.id = s.employee_id WHERE e.emp_id = 'ACV-0006' AND s.month = to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM');"`
   Window B as **ACV-0007** (Mariam): open `http://localhost:3000/performance/scorecards/<that id>`. **Expected:** "Not found" (the API answers `404`, not `403`: it does not even confirm the scorecard exists).
   Window B as the Director: **Activity**, **Search**, action **Blocked**: a "Tried to open ... (no permission)" record for Mariam.

### IT-37 · Starting the API again changes nothing

**Joins:** start-up catch-up, idempotence of the monthly job and its mails.

1. Note how many mails Mailpit holds. Stop the API (Ctrl+C), start it again (`npm start -w backend`), wait a minute.
2. `sql "SELECT month, count(*) AS scorecards, max(recompute_count) AS recomputes FROM scorecards GROUP BY month ORDER BY month;"` and `sql "SELECT dedupe_key, status FROM scheduled_jobs WHERE type = 'scorecard.monthly' ORDER BY 1;"`

**Expected:** 11 scorecards for `2026-10` and 11 for `2026-11`, `recomputes` 0 and 1: a restart makes no second set and does not touch Fahad's scorecard; both monthly jobs `succeeded`, no new job rows; **no new** "drafts are waiting" mail.
*Optional, only after this case:* repeat IT-35 on `QA M6 A` and use the inbox's **Change rating** (stars, then **Approve with N stars**): the decision text is "Rating changed after review." and the scorecard is recalculated a second time.

### IT-38 · The automated database and browser suites

**Joins:** everything, from the code's side. Run when you are **not** testing in the browser (they use the `aceva_test` database and ports 4100 and 3100).

```powershell
npm run build:contracts
npm test -w backend -- m4- m5- m6-
```

**Expected:** 10 test files, **294 tests passed** (about 3 minutes): M4 `m4-recording`, `m4-alerts`, `m4-time`, `m4-logout-reason`; M5 `m5-foundation` 22, `m5-core` 68, `m5-automation` 38; M6 `m6-foundation` 34, `m6-core` 46, `m6-automation` 23. (A clock test that moves the fake clock by a fixed number of hours can fail only after 23:00
Pakistan time: re-run it in the morning before calling it a bug.) The whole suite: `npm test`, all passing.
Optional, memory permitting (the production build of the website is heavy): `npx playwright install chromium` once, then `npm run test:e2e`. Specs for M5 and M6 exist (`e2e/m5-live.spec.ts`, `e2e/m6-live.spec.ts`); **none exists for M4**, so M4's screens depend on the manual cases above.

### IT-26 · A person leaves: their open tasks move to the manager (Module 3 to Module 5)

**Do this at the very end of Part B, after IT-38.** It ends Danish Iqbal's employment, which would change the Module 6 numbers (a leaver gets no scorecard). To get him back, reset (2.4) before Part C.

**Joins:** the leaving flow (M3), the hand-over (M5), history, mail.

1. Window B as the Director: assign `QA leaver task` to **Danish Iqbal** (ACV-0011). Window A: assign `QA closed on leaving` to Danish too (Omar assigned it himself).
2. Window B as the Director: **People**, **Danish Iqbal**, **Last working day**. **Expected:** the dialog says there are **2 open tasks**. Set yesterday as the last working day and save.
3. Window A: **Tasks**.

**Expected:** `QA leaver task` now belongs to **Omar**, with a History line "Employee left"; `QA closed on leaving` is **Cancelled** with "Closed on hand-over: the assigner takes over" (Omar assigned it, so he cannot review it himself).
Omar gets **one** mail listing what moved and what was closed and why. Danish can no longer sign in. A task that was already submitted or under review would be kept with the leaver so it can still be approved.
To get Danish back for Part C, reset the database (2.4).

Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____

---

# Part C: system tests (the whole product as real people use it)

Goal: prove that the finished product works for every role over a whole story, keeps its rules under pressure, is safe, and recovers.
**Start from a clean database**: stop the API, run the reset in 2.4 (Mailpit first, then the API), and set up two-step login again for ACV-0001, 0003, 0004, 0010 (keys change).
Result line for every case: `Result: ☐ Pass ☐ Fail ☐ Blocked · Bug #____`

## ST-01 · Who can see and do what (role by screen)

Sign in as each role and tick every cell. A cell that is wrong is a **High** bug (a person sees or does something their role forbids) or a **Medium** bug (something they should have is missing).
Sales means ACV-0009, Finance means ACV-0010; they have the same rights as a developer in these modules.

### ST-01a · Module 4 (Activity)

| Check | Developer (0006, 0007) | CTO (0004) | Director (0003) | Owner (0001) | Sales / Finance |
|---|---|---|---|---|---|
| Tabs on **Activity** | My activity only | Online now, Timeline, Reports, Alerts, My activity (**no Search**) | Online now, Timeline, Search, Reports, Alerts, My activity | Online now, Timeline, Search, Reports, Alerts | My activity only |
| **Online now** lists | (no tab) | His developers and SQA only: **not Sales** | Everyone below him, Sales included | Everyone signed in | (no tab) |
| Force sign-out, lock, unlock | No | Yes, for his people (confirm with password and code) | Yes, for people below him | **No**: "View only" | No |
| Mark an alert as checked | No | Yes, not for an alert about himself | Yes, not for an alert about himself | **No**: "View only. To be checked by ..." | No |
| `.../api/v1/activity/online` typed in the address bar | `403` | `200` | `200` | `200` | `403` |
| Sees another person's timeline | No (`403`) | His line only | Everyone below him | Everyone | No |

### ST-01b · Module 5 (Tasks)

| Check | Developer | CTO | Director | Owner | Sales / Finance |
|---|---|---|---|---|---|
| **Assign task** button | No | Yes: his five developers and SQA only | Yes: everyone below him | **No** | No |
| Views | My tasks, My to-dos (no Workload) | + List, Board, Calendar, Workload | the same as the CTO | Every work task, **view only** | like a developer |
| Approve, send to rework | No | Tasks he assigned (or as a stand-in) | Tasks he assigned (or as a stand-in) | **No** | No |
| Comment, attach a file on a work task | Yes (his own) | Yes | Yes | **No** (hidden; the API answers `403`) | Yes |
| Another person's personal to-do | Never | Never | Never | Never | Never |
| Change the size table (API) | `403` | `403` | **Allowed** | `403` | `403` |
| Add a holiday (API) | `403` | `403` | **Allowed** | `403` | `403` |

### ST-01c · Module 6 (Performance)

| Check | Developer | CTO | Director | Owner | Sales / Finance |
|---|---|---|---|---|---|
| Tabs on **Performance** | My performance, Disputes | My performance, Team, Review queue, Disputes | the same as the CTO | Team (all), scorecards, **view only** | My performance, Disputes |
| Sees scorecards of | His own, **released only** (never a draft) | Development and SQA (drafts too); **never Sales or Finance** | Everyone below him | Everyone | His own, released only |
| Remark and release | No | His developers' scorecards | The CTO's, Sales' and Finance's | **No** | No |
| Decide a dispute | No | Only when he is the decider (a rating given below him) | Ratings the CTO or he gave | **No** | No |
| Save score weights | `403` | `403` (he may read them) | **Allowed** | `403` (read only) | `403` |
| Own scorecard | Yes | Yes (a draft until the Director releases) | Released by the system | **None** (the Owner is not scored) | Yes (Sales: no score yet) |

## ST-02 · A full month at Aceva (the story)

**Time:** about 2 hours. **Needs:** the clean database, Mailpit open, Windows A (Omar), B (rotating) and C (Edge). Run it before about the 25th of the month, so every deadline you set can stay **inside the month** (the month a task counts in is the month of its current approved deadline).
The click-by-click detail is in the cases named in the last column. After every scene look at three places: the screen, Mailpit and, where it says so, the database.

| # | Scene | Who does what | Must be true afterwards | Details in |
|---|---|---|---|---|
| 1 | **Monday morning** | Owner, Director and CTO sign in with their codes; Fahad, Mariam, Ali, Nida and Hira sign in (Hira in Edge) | Online now (Director) lists everyone; the CTO's list has no Sales person; every sign-in is in the timeline with Karachi | IT-03, ST-01a |
| 2 | **The CTO plans the work** | Omar assigns Fahad three S tasks (`QA story A`, `B`, `C`), Mariam one M task `QA story login`, Nida an L task (overload warning, confirmed) | Warnings shown and confirmed; mails "New task" to each person; Workload view shows Nida at 40 h of 20 in red | IT-12, IT-13, UT-M5-04 |
| 3 | **Work happens** | Fahad starts and submits A, B, C; Mariam starts `QA story login`, **asks for one more working day** (still in the month), Omar approves, Mariam submits on time; Omar sends C back for rework, Fahad redoes and resubmits | Statuses and history match; original deadline kept next to the new one; mails "Waiting for your review", "Extension approved", "Sent back for rework" | IT-13 to IT-15, IT-28 |
| 4 | **Review** | Omar approves A 4★, B 4★, C 2★ and `QA story login` 4★ from **Approvals** | Fahad's live figure: **83.4, Good**. Mariam's: **92.2, Excellent** (Quality 80, On-time 100, Completion 100, Rework 0; the weights shared among four measured metrics) | IT-28, UT-M6-01 |
| 5 | **Something suspicious** | Ali types the three finance addresses; Omar marks the alert as checked with a note. (Lock test of IT-05 only if you have not run it in the last 15 minutes) | High alert, two mails, checked by Omar; the Director sees it too | UT-M4-02, IT-07 |
| 6 | **Month end** | Run the current month by hand (`sql` from IT-30) | 11 drafts; the Director's is released by the system; Fahad's **83.4 Good**, Mariam's **92.2 Excellent**; three kinds of mail; nobody else has a score (no rated work) | IT-30 |
| 7 | **Reviews** | Omar adds a remark and releases Fahad's and Mariam's; the Director reviews and releases the CTO's, Sales' and Finance's | Employees receive "Your November 2026 scorecard is ready" without a score in the mail; the Owner sees everything and can change nothing | IT-31, IT-36 |
| 8 | **The employee answers** | Fahad acknowledges, then disputes `QA story C` (2★); the Director changes it to 4★ | Fahad's score **88.5 Excellent**, still on v1 weights; mails "Rating disputed", "Rating changed"; the old review is kept | IT-32, IT-34 |
| 9 | **The Director changes the rules** | Saves Standard v2 (Quality 30, On-time 30) | Old scorecards keep v1; Fahad's live view shows v2 | IT-33 |
| 10 | **Audit** | Director searches Activity for the whole story, exports it | Every step is findable; the export is logged; the large-export alert appears if the limit is low | IT-08, IT-24 |
| 11 | **Next morning** | Leave the API running past 00:15 and 09:00 | Yesterday's summaries exist; the daily "Overdue:" mail goes out for any overdue task; no job `failed` | IT-11, IT-19 |

**Expected overall:** every "must be true" cell holds; the API window shows no unhandled error; the browser consoles show no red errors; ST-11 passes.

## ST-03 · Security and privacy

### ST-03a · Nobody gets in without signing in

1. In a **new private window** (not signed in) open `http://localhost:3000/tasks`, `/performance`, `/activity`. **Expected:** each goes to the login page.
2. In that window's console run `await fetch('http://localhost:4000/api/v1/tasks',{credentials:'include'}).then(r=>r.status)`. **Expected:** `401`.
3. Sign in, open **Tasks**, sign out, press the browser's **Back** button. **Expected:** no task data is shown (the login page, or a page that asks you to sign in).

### ST-03b · The session cookie cannot be read by scripts

Signed in, press **F12**, tab **Application** (Chrome), **Cookies**, `http://localhost:3000` or `localhost`. **Expected:** the cookie `aceva_session` is marked **HttpOnly** and **SameSite: Lax**; `document.cookie` in the Console does not show it. (**Secure** is set only in production over HTTPS, so it is off on this computer.)

### ST-03c · Guessing addresses and ids shows nothing

1. Window B as **ACV-0007**: open a task page of **another** person's task, `http://localhost:3000/tasks/<TSK number of one of Fahad's>`. **Expected:** "Not found".
2. As **ACV-0006** open the scorecard address of another person (IT-36 step 5): "Not found".
3. As **ACV-0007** in the console: `await api('GET','/activity/events')`, `await api('GET','/activity/timeline?empId=ACV-0004')`, `await api('GET','/tasks/<Fahad's TSK number>')`. **Expected:** `403` or `404`, never data.
4. As the Owner try `await api('POST','/tasks',{...})` (any valid body, assignee a developer). **Expected:** refused; no task is created.

### ST-03d · Text is shown as text (no script, no code runs)

1. Window A: assign a task titled `QA <img src=x onerror=alert(1)>` with the description `<script>alert(1)</script> '; DROP TABLE tasks;--`, then add a comment with the same text.
2. Look at it in the **List, Board, Calendar, Approvals, the task page, Activity search** and open the email in Mailpit.
3. `sql "SELECT count(*) FROM tasks;"`

**Expected:** the characters are shown as plain text everywhere; **no pop-up** appears; the mail shows the text, not an image or script; the `tasks` table still exists and the count is right.

### ST-03e · The tracking data holds no secrets or request contents (fair use F1 and F3)

After a day of testing run:

```powershell
sql "SELECT count(*) AS bad_rows FROM activity_events WHERE details::text ILIKE '%password%' OR details::text ILIKE '%csrf%' OR description ILIKE '%Aceva12345%';"
sql "SELECT count(*) AS bad_audit FROM audit_log WHERE details::text ILIKE '%Aceva12345%';"
sql "SELECT DISTINCT jsonb_object_keys(details::jsonb) AS detail_keys FROM activity_events WHERE details IS NOT NULL AND jsonb_typeof(details::jsonb) = 'object' ORDER BY 1;"
```

**Expected:** `bad_rows` 0 and `bad_audit` 0; the list of detail keys is short and harmless (the route, how a session ended, rows exported, and similar): **no** `body`, `password`, `code`, `salary` amount, `token` or `cookie`. Pay and bank **values** are in no record.

## ST-04 · Double clicks, two windows and races

1. **Double-click Assign.** Window A: fill the sheet with the title `QA double` and **double-click** Assign quickly. `sql "SELECT count(*) FROM tasks WHERE title = 'QA double';"` **Expected: 1.** (Two tasks is a **Medium** bug.)
2. **Double-click Submit for review and Approve.** **Expected:** one history line and one mail each.
3. **The same click in two tabs.** Open the same submitted task in two tabs of Window A and press **Approve** in both, one right after the other. **Expected:** one succeeds; the other shows a clear message (not a blank page or a technical code); the task has exactly **one** approval:
   `sql "SELECT count(*) FROM task_reviews r JOIN tasks t ON t.id = r.task_id WHERE t.title = '<that title>' AND r.decision = 'approved';"` returns 1.
4. **A stale page.** Window B shows Mariam's task as **Assigned** in two tabs. In tab 1 press **Start work**; in tab 2 (still showing Assigned) press **Start work** again. **Expected:** a readable message ("already started" in plain words), the page updates when reloaded, no duplicate history.
5. **Acknowledge twice.** Fahad acknowledges the same scorecard in two tabs. **Expected:** the second is refused with a clear message.

## ST-05 · Time zones and the calendar

1. **Everything on screen is Pakistan time.** Sign in and compare the time of your login in **Activity** with the Windows clock (UTC+5). **Expected:** equal. (`psql` shows `+05`; the API sends UTC: both are the same instant.)
2. **A browser in another time zone.** In Chrome **F12**, open the three-dots menu, **More tools**, **Sensors**; under **Location** choose **Other...** and type `America/New_York` in **Timezone ID**; reload. **Expected:** Activity times, task deadlines (18:00), the suggested deadline and the Calendar all still show **Pakistan time**; "today" in the Assign sheet is Pakistan's today. Any screen that follows the browser's time zone is a **Medium** bug.
3. **A deadline across midnight.** In the Window A console create two tasks for Ali, one at 23:00 on the last day of this month and one at 00:30 on the 1st of next month (Pakistan time):
   ```js
   const first = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1) - 5 * 3600e3; // 00:00 on the 1st of next month, Pakistan time
   const b = { assignee:'ACV-0008', size:'XS', estimatedHours:1, startDate:new Date().toISOString(), confirmWarnings:true };
   await api('POST','/tasks',{ ...b, title:'QA edge 1', deadline:new Date(first - 3600e3).toISOString() });
   await api('POST','/tasks',{ ...b, title:'QA edge 2', deadline:new Date(first + 1800e3).toISOString() });
   ```
   Then `sql "SELECT number, deadline FROM tasks WHERE title LIKE 'QA edge%' ORDER BY deadline;"` **Expected:** two `201`s; the database shows `... 23:00:00+05` on the last day and `... 00:30:00+05` on the 1st; the Calendar puts them on those two different days. (Which month each counts in is pinned by the automated `perf-month` test.)
4. **Weekends and holidays** are covered in UT-M5-02; repeat one row on a different browser time zone (step 2) to see the same answer.

## ST-06 · Recovery and resilience

1. **A normal stop loses nothing.** Window B: as Mariam open three different screens, then at once stop the API with **Ctrl+C**, start it again, and look at her **Timeline** (Window A) and choose **Everything**. **Expected:** the three screens are there (the buffer is written on a normal stop).
2. **The API is down while the website is open.** Stop the API. In the website click a screen and try an action. **Expected:** a clear error message (not a blank page, not an endless spinner); nothing is created. Start the API: **Expected:** the people are **still signed in** (sessions live in Redis and the database) and everything works again after a reload.
3. **A reminder that was due while the API was off.** Assign an XS task with a deadline in 3 minutes, stop the API, wait 5 minutes, start it. **Expected:** the "Due now" mail arrives soon after start (a reminder up to 2 hours late is still sent; later than that it is dropped) and the task shows **Overdue**.
4. **Optional, administrator PowerShell, a quiet moment.** `Stop-Service postgresql-x64-17`: `http://localhost:4000/api/v1/health` reports the database as not up, the website shows errors, **nothing crashes**; `Start-Service postgresql-x64-17`: the site recovers (say whether the API needed a restart: if it did, log a **Medium**). Do the same for `Memurai` (Redis): nobody is let in without a session while it is off, and sign-in works again after it starts.
5. **A mail server that is down** is IT-10.

## ST-07 · Usability and compatibility

| # | Check | Expected |
|---|---|---|
| a | Run IT-13 in **Chrome** for Omar and **Edge** for Mariam; repeat one flow in **Firefox** if installed | The same behaviour and the same words |
| b | **Screen sizes** (F12, device toolbar): 1920×1080, 1366×768, a tablet (768 wide), a phone (390 wide), on Tasks (List, Board, Assign sheet), a task page, Performance (dial, tables), Activity | Nothing cut off or overlapping; buttons reachable; wide tables scroll inside themselves, not the whole page; the Assign sheet fits and scrolls |
| c | **Keyboard**: Tab through the Assign sheet and the dispute dialog; **Esc** closes a dialog; **Enter** sends a form | A sensible tab order; a visible focus mark; focus stays inside an open dialog |
| d | **Empty and waiting states**: a person with no tasks, no alerts, no scorecard; **Slow 3G** (DevTools Network); **Offline** | Friendly sentences ("No score yet", "No scorecard yet", "Not available yet"); loading skeletons, not blank pages; a clear offline error |
| e | **Errors are human**: cause the cases of UT-M5-05 through the screens (two tabs, a stale page, a wrong action) | The user sees a sentence, never a raw code such as `invalid_state` or `403` |
| f | **Zoom 200%** and colour: is every meaning clear without colour? | "Overdue", "High", "Draft" are words, not only red or amber |
| g | **Deep links and reload**: copy a task URL, open it in a new tab (signed in); reload on every tab of Activity and Performance; sign out and open the copied link | The right page loads; reload keeps you where you are; signed out, the login page then returns you to the link |

## ST-08 · Speed and volume

1. In Window A console create 50 small tasks for Nida (warnings confirmed), then open **List, Board, Calendar and Workload**:
   ```js
   for (let i = 1; i <= 50; i++) console.log(i, (await api('POST','/tasks',{ title:'QA bulk ' + i, assignee:'ACV-0013', size:'XS', estimatedHours:0.5, startDate:new Date().toISOString(), deadline:day(10), confirmWarnings:true }))[0]);
   ```
2. With **F12**, **Network**, reload each main screen of Modules 4 to 6 and read the **Time** column.
3. Leave **Activity**, **Online now** open for three minutes and count the requests.

**Expected:** all 50 are made (`201`); each screen is usable within about 3 seconds; a typical API call is under half a second and **none is over 2 seconds**; the idle screen makes only a few requests a minute (the 60-second heartbeat and the screen's own refresh), nothing in a tight loop; the API window shows no errors.
Anything slower is a **Medium** bug with the request name and time. **Cleanup:** cancel the bulk tasks (the list loop in UT-M5-06, with `'QA bulk'`), or leave them, since Part C ends with a reset anyway.

## ST-09 · Regression smoke: the other modules still work

Modules 4 and 5 touch every other module (the global recorder, the shared approvals inbox, the shared holiday calendar). Open each page, check that it shows data, and look at the API window and the Console for errors.

| Page | Who | Expected |
|---|---|---|
| Login, two-step code, **Account** (My devices) | Any | Works; devices listed |
| **People** list and a profile (reveal needs confirm-again) | Director | Works; reveals are recorded (IT-09) |
| **Org and access** (departments, stand-ins) | Director | Works |
| **Attendance** (check in, My attendance) and **Leave** (request leave) | Mariam | Works; the leave request reaches the Director |
| **Approvals** | Director | The leave request, the task items and the scorecard items are listed **together, none twice**; approving the leave works |
| **Payroll** (runs) and **Finance** (ledger, banking) | Director, Sana | Open without error |
| **Settings**, **Audit** | Director | Open without error; **Audit** lists the module actions of this guide |
| **Home** | Each role | The widgets (tasks, My performance, activity) show real data |

**Expected:** nothing breaks; every page of these modules appears in **Activity** under its module name; no `5xx`.

## ST-10 · Exploratory sessions (free testing with a goal)

Three sessions of 45 minutes. Write short notes as you go: *what I tried*, *what I saw*, *what looked wrong*, *questions*. Anything wrong goes in the bug log.

| Charter | Goal | Ideas |
|---|---|---|
| **1. Break the Assign sheet** | Find input the form or server handles badly | Emoji, a 200-character title, a 10,000-character description, pasted HTML, copy and paste of dates, the Start date after the deadline, opening the sheet in two tabs, closing it half way, the browser Back button, changing the size after typing hours |
| **2. A manager under pressure** | Find wrong history, wrong mails, wrong people | Reassign, hold, resume, change the deadline and decide extensions on the same task in quick succession; a stand-in switched on and off; a task with a pending extension that is cancelled; check History and Mailpit for spam or the wrong recipient |
| **3. A curious employee** | Find anything a person can see or do outside their role | Change ids in addresses, use the console `api` helper on other people's endpoints, use two tabs and Back, open links from old emails after a role or line change, try the Owner-only and Director-only actions as a developer |

## ST-11 · The trail and the data after the story

Run after ST-02 (and again at the end of Part C).

```powershell
sql "SELECT action, count(*) FROM audit_log GROUP BY 1 ORDER BY 2 DESC;"
sql "SELECT type, count(*) AS total, count(processed_at) AS processed, max(attempts) AS max_attempts FROM outbox_events GROUP BY 1 ORDER BY 1;"
sql "SELECT type, last_error, processed_at IS NOT NULL AS processed FROM outbox_events WHERE last_error IS NOT NULL;"
sql "SELECT type, status, count(*) FROM scheduled_jobs GROUP BY 1,2 ORDER BY 1,2;"
sql "SELECT count(*) AS approved_without_review FROM tasks t WHERE t.personal = false AND t.status = 'approved' AND NOT EXISTS (SELECT 1 FROM task_reviews r WHERE r.task_id = t.id AND r.decision = 'approved');"
sql "SELECT count(*) AS work_tasks_without_assignee FROM tasks WHERE personal = false AND assignee_id IS NULL;"
sql "SELECT month, count(*) AS scorecards, max(recompute_count) AS recomputes FROM scorecards GROUP BY month ORDER BY month;"
```

**Expected:**

- The audit list holds the actions of every scene (`task.created`, `task.start`, `task.submit`, `task.approve`, `task.rework`, `task.extension.requested`, `task.extension.approved`, `scorecard.released`, `scorecard.acknowledged`,
  `scorecard.dispute.raised`, `scorecard.dispute.decided`, `settings.score_weights.created`, and so on).
- Every event type has `processed` equal to `total`, except types nobody consumes yet (for example `employee.offboarded`); `max_attempts` is small (more than 1 only for the time Mailpit was off). A `last_error` (for example `connect ECONNREFUSED 127.0.0.1:1025`, Mailpit off) may remain on an event, but that event must now show `processed` true: an event with an error that is **still unprocessed** after Mailpit is back is a **High** bug.
- **No scheduled job is `failed`.** The two integrity counts are `0`. Scorecards: one set per month, `recomputes` as in IT-34.
- **The mail list** (Appendix C) shows every mail of the story, each once, to the right person, with no score in any scorecard mail.
- The API window has **no** "Unhandled" or stack-trace lines.

## ST-12 · Open decisions for the owner

Not tests: questions the build left open. For each, tick the decision and note it. "Accept" means the module is fine as built.

| # | Decision | Accept as built | Change | Note |
|---|---|---|---|---|
| M4-D18 | The CTO's "security events" are the **Alerts screen** only (every alert, nothing else) | ☐ | ☐ | |
| M4-R | Retention: tracking tables only grow; sessions and screens 1 year, actions 3, finance-linked 10 years need a clean-up policy | ☐ | ☐ | |
| M4-F4 | Storing and enforcing the tracking-policy tick at first login (today only shown and ticked) | ☐ | ☐ | |
| M5-1 | Finished work (submitted or under review) of a leaver moves to the manager unless he could not take it | ☐ | ☐ | |
| M5-2 | A pending extension on a task that closes stays pending (not listed, cannot be decided) | ☐ | ☐ | |
| M5-3 | Overdue notices go to the assigner **and** the assignee's manager | ☐ | ☐ | |
| M5-4 | Tasks that cannot move on a leaver's last day are closed with a history line and a mail | ☐ | ☐ | |
| M6-1 | A task still in review when the monthly job runs counts as handed in, earns no points and is never updated (run the job later, for example the 3rd working day?) | ☐ | ☐ | |
| M6-2 | A monthly job that failed 5 times is not re-armed by itself | ☐ | ☐ | |
| M6-3 | An open dispute cannot be decided by anyone else if its decider leaves | ☐ | ☐ | |

---

# Part D: bugs, results and sign-off

## D1. How to report a bug

Copy this for every bug (or keep it as a row in a spreadsheet). Be specific enough that someone else can repeat it without asking you.

```
Bug #:            (next number)
Title:            one line: what is wrong
Test case:        for example IT-13 step 4
Severity:         Critical / High / Medium / Low   (section 1.4)
Module:           M4 / M5 / M6 / other
Who and where:    ACV-0007, Window B (Chrome private), page /tasks/TSK-0003
Steps to repeat:  1. ...  2. ...  3. ...
Expected:         (copy the Expected line)
Actual:           what really happened (exact words on screen)
Evidence:         screenshot file name; API window lines; Mailpit subject; the sql output
When and build:   date, time (Pakistan), commit (git log -1 --oneline)
Status:           Open / Fixed / Re-tested OK / Won't fix (with the owner's reason)
```

**Bug log** (one row per bug):

| # | Case | Severity | Title | Status | Re-tested (date, by) |
|---|---|---|---|---|---|
| 1 | | | | | |
| 2 | | | | | |
| 3 | | | | | |

When a bug is fixed, re-run **the failed case** and **the cases next to it** (the same module and the same screen), not only the one step.

## D2. Results sheet

Mark each case. `P` pass, `F` fail, `B` blocked.

| ID | Case | P / F / B | Bug # |
|---|---|---|---|
| UT-00 | The automated unit tests all pass | | |
| UT-M4-01 | Idle after 5 minutes | | |
| UT-M4-02 | Three refused finance screens raise an alert; two do not | | |
| UT-M4-03 | The alert rules read their limits from the settings table | | |
| UT-M4-04 | The "still here" signal accepts only a yes/no | | |
| UT-M4-05 | Tracking tables are insert-only | | |
| UT-M5-01 | The size table | | |
| UT-M5-02 | Suggested deadline: working days, holidays, 18:00 | | |
| UT-M5-03 | Deadline checks, one rule at a time | | |
| UT-M5-04 | Weekly workload: at capacity is fine, over warns | | |
| UT-M5-05 | The status machine through the API | | |
| UT-M5-06 | Creating a task: one bad field at a time | | |
| UT-M6-01 | The score formula | | |
| UT-M6-02 | Band edges | | |
| UT-M6-03 | Rounding half up | | |
| UT-M6-04 | Score weights validation | | |
| UT-M6-05 | Scorecard numbers can never be edited | | |
| UT-M6-06 | Visibility and "nothing is invented" | | |
| IT-01 | The website really talks to the server | | |
| IT-02 | A walk through every screen: no errors, no false "blocked" | | |
| IT-03 | Sign-in, wrong password and sign-out are recorded | | |
| IT-04 | The three ways a session ends | | |
| IT-05 | Five wrong passwords lock an account | | |
| IT-06 | A new device and a new city raise alerts | | |
| IT-07 | Marking an alert as checked | | |
| IT-08 | Search, old and new values, export, large-export alert | | |
| IT-09 | Salary, bank and CNIC views recorded without values | | |
| IT-10 | A mail server that is down | | |
| IT-11 | The nightly summary (next morning) | | |
| IT-12 | Assigning goes only down the line | | |
| IT-13 | A task from assignment to approval, with mails | | |
| IT-14 | Rework, and who may review | | |
| IT-15 | Extension requests | | |
| IT-16 | Comments, mentions and files | | |
| IT-17 | Manager controls | | |
| IT-18 | Personal to-dos are private | | |
| IT-19 | Reminders | | |
| IT-20 | A repeating task | | |
| IT-21 | A stand-in becomes the reviewer | | |
| IT-22 | List, Board, Calendar and Workload agree | | |
| IT-23 | A holiday added in Attendance changes deadlines | | |
| IT-24 | Every task action is recorded in Activity | | |
| IT-25 | The task rules hold in the database | | |
| IT-26 | A person leaves: hand-over (last) | | |
| IT-27 | The first monthly run invents nothing | | |
| IT-28 | Rated work reaches the live figures | | |
| IT-29 | What counts toward a month | | |
| IT-30 | Run the current month by hand | | |
| IT-31 | The reviewer: team, remark, release | | |
| IT-32 | The employee acknowledges and disputes | | |
| IT-33 | New weights: old scorecards keep theirs | | |
| IT-34 | The Director decides: change the rating | | |
| IT-35 | Keep a rating; the dispute rules | | |
| IT-36 | Who sees whose results | | |
| IT-37 | Starting the API again changes nothing | | |
| IT-38 | The automated database and browser suites | | |
| ST-01a / b / c | Role by screen: Activity, Tasks, Performance | | |
| ST-02 | A full month at Aceva | | |
| ST-03 | Security and privacy (a to e) | | |
| ST-04 | Double clicks, two windows and races | | |
| ST-05 | Time zones and the calendar | | |
| ST-06 | Recovery and resilience | | |
| ST-07 | Usability and compatibility | | |
| ST-08 | Speed and volume | | |
| ST-09 | Regression smoke | | |
| ST-10 | Exploratory sessions (3) | | |
| ST-11 | The trail and the data after the story | | |
| ST-12 | Open decisions answered | | |

Totals: Pass ____ · Fail ____ · Blocked ____ of ____ cases. Open bugs: Critical ____ · High ____ · Medium ____ · Low ____

## D3. When a module counts as accepted

A module (M4, M5 or M6) is accepted when **all** of these are true:

1. Every unit case of that module and every system case that touches it **pass**; every integration case passes, or each failure has a bug marked Low or Medium that the owner accepted in writing.
2. **No Critical or High bug is open.** Every fixed bug was re-tested with its neighbouring cases.
3. The automated checks pass on the final code: UT-00 and IT-38, plus `npm run typecheck` and `npm run lint` (no errors).
4. The open decisions in ST-12 for that module are answered.
5. A second person (Samad, SQA) has repeated ST-01, ST-02 and ST-03 on their own and agrees.

When accepted, change the **Status** line at the top of `docs/M4-ACCEPTANCE.md`, `M5-ACCEPTANCE.md` or `M6-ACCEPTANCE.md` from "BUILT, NOT YET ACCEPTED" to "ACCEPTED" with the date.

## D4. Sign-off

| Module | Result | Tester | Date | SQA (Samad) | Date |
|---|---|---|---|---|---|
| Module 4: activity tracking | ☐ Accepted ☐ Not yet | | | | |
| Module 5: tasks, size and deadline | ☐ Accepted ☐ Not yet | | | | |
| Module 6: performance and results | ☐ Accepted ☐ Not yet | | | | |

---

# Appendix A: PowerShell and SQL cheat sheet

All commands run in PowerShell from the project folder, after the helpers of 2.3.

| Want to | Command |
|---|---|
| Start Mailpit | `mailpit` (or `& "$env:LOCALAPPDATA\Microsoft\WinGet\Links\mailpit.exe"`) |
| Build and start the API | `npm run build:contracts`, `npm run build -w backend`, `npm start -w backend` |
| Start the website | `npm run dev -w aceva-digital-system-web` |
| Stop what is listening on port 4000 (a stuck API) | `Get-NetTCPConnection -LocalPort 4000 -State Listen \| ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }` (use 3000 for the website, 8025 for Mailpit) |
| Empty Mailpit | the **Delete all** button, or `Invoke-RestMethod -Method Delete http://127.0.0.1:8025/api/v1/messages` |
| List the mails | `mails` |
| A clean demo database | stop the API, then `npm run db:reset -w backend`, `npm run db:seed`, `$env:DEMO_PASSWORD = "Aceva12345"; npm run db:seed:passwords -w backend`, start the API |
| A two-step code | `totp "KEY"` |
| An interactive database prompt | `& "D:\PostgreSQL\17\bin\psql.exe" $db` (leave with `\q`) |
| The current commit | `git log -1 --oneline` |

Useful queries (`sql "..."`):

| Want to see | Query |
|---|---|
| The people | `SELECT emp_id, status FROM employees ORDER BY emp_id;` |
| All tasks | `SELECT number, title, status, size, points, deadline, original_deadline FROM tasks ORDER BY number;` |
| Reviews of tasks | `SELECT t.number, r.decision, r.rating, r.reason FROM task_reviews r JOIN tasks t ON t.id = r.task_id ORDER BY r.created_at;` |
| A task's history | `SELECT h.at, h.kind, h.from_status, h.to_status, h.reason FROM task_history h JOIN tasks t ON t.id = h.task_id WHERE t.number = 'TSK-0001' ORDER BY h.at;` |
| Alerts | `SELECT occurred_at, kind, severity, rule FROM security_alerts ORDER BY occurred_at DESC LIMIT 20;` |
| The latest activity | `SELECT occurred_at, action, module, target, description FROM activity_events ORDER BY occurred_at DESC LIMIT 20;` |
| Waiting background work | `SELECT type, status, run_at FROM scheduled_jobs WHERE status = 'pending' ORDER BY run_at;` |
| Events not yet handled | `SELECT type, attempts, last_error FROM outbox_events WHERE processed_at IS NULL ORDER BY occurred_at;` |
| Scorecards | `SELECT e.emp_id, s.month, s.kind, s.status, s.score, s.band, s.task_count FROM scorecards s JOIN employees e ON e.id = s.employee_id ORDER BY s.month, e.emp_id;` |
| Score weights | `SELECT kind, version_no, weights::text FROM score_weight_versions ORDER BY kind, version_no;` |
| Holidays | `SELECT date, name, archived_at IS NOT NULL AS archived FROM holidays ORDER BY date;` |
| The server's own time zone | `SHOW timezone;` (the API itself always works in UTC) |

# Appendix B: the rule calculator

Runs the real rule code on numbers you choose, so you can check a hand calculation without waiting for real data. It creates a temporary file in `backend` and removes it. Change the numbers, run again.

```powershell
Set-Location backend
@'
import { computeScore, bandOf } from './src/performance/rules/perf-score';
import { suggestedDeadline, pakistanInstant } from './src/tasks/rules/task-deadlines';
import { workloadAfter } from './src/tasks/rules/task-workload';

// 1. Score. Weights in whole percents. A metric that is not available is null.
const w = { quality: 35, onTime: 25, completion: 20, rework: 10, attendance: 10 };
const s = computeScore('standard', { quality: 66.7, onTime: 100, completion: 100, rework: 33.3, attendance: null }, w);
console.log('score', s, s === null ? 'no score' : bandOf(s));

// 2. Suggested deadline. Start day and time (Pakistan time), working days of the size (XS 0, S 1, M 3, L 7), holidays.
const holidays = ['2026-11-09', '2026-12-25'];
const d = suggestedDeadline(pakistanInstant('2026-12-24', '10:00'), 1, holidays);
console.log('deadline (UTC)', d?.toISOString(), '(13:00 UTC is 18:00 Pakistan time)');

// 3. Workload. Open hours, hours being added, weekly capacity.
console.log(workloadAfter({ openHours: 24, addedHours: 16, capacity: 40 }));
'@ | Set-Content -Encoding utf8 try-rules.ts
npx tsx try-rules.ts
Remove-Item try-rules.ts
Set-Location ..
```

**Expected output for the numbers above:** `score 83.4 good`, `deadline (UTC) 2026-12-28T13:00:00.000Z`, and a block with `after: 40`, `over: false`.

# Appendix C: the mail checklist

Every mail appears in Mailpit. A mail is never sent to the person who did the action, to a person who left, or about a personal to-do; a reassigned task sends no mail; **no scorecard mail carries a score**.

| When | To | Subject (starts with) | Cases |
|---|---|---|---|
| An alert is raised (any of the six rules) | The Director and the CTO (omar@, bilal@) | "Security alert: <rule> (<Emp-ID>)" | UT-M4-02, IT-05, IT-06, IT-08, IT-09 |
| A task is assigned | The person doing it | "New task TSK-n: <title>" | IT-13 |
| A task is handed in | The reviewer | "Waiting for your review: TSK-n" | IT-13 |
| A task is approved | The person doing it | "Approved: TSK-n" (with the rating) | IT-13 |
| A task is sent back | The person doing it | "Sent back for rework" | IT-14 |
| An extension is decided | The person who asked | "Extension approved: TSK-n" (or the rejection) | IT-15 |
| A task is put on hold, resumed or cancelled | The person doing it | "Put on hold: ...", "Cancelled: ..." | IT-17 |
| Someone is @mentioned | The mentioned person (who can see the task) | "<Name> mentioned you on TSK-n" | IT-16 |
| Reminders | The person doing it (and the manager when overdue) | "Half the time has passed", "Due in 24 hours", "Due now", "Overdue" | IT-19 |
| A person leaves | The new owner (one mail) and each other assigner of a closed task (one mail) | A summary of what moved and what was closed | IT-26 |
| The monthly job makes drafts | Each reviewer | "N draft scorecards to review: <Month Year>" | IT-27, IT-30 |
| A scorecard is released | The employee | "Your <Month Year> scorecard is ready" | IT-27, IT-31 |
| A rating is disputed | The decider (the Director) | "Rating disputed: TSK-n" | IT-32 |
| A dispute is decided | The employee | "Rating changed: TSK-n" (or the rating-kept mail) | IT-34, IT-35 |

# Appendix D: words used in this guide

| Word | Meaning |
|---|---|
| **Maker-checker** | The person who does something is never the person who approves it (nobody reviews their own task or releases their own scorecard; an alert about you is checked by somebody else) |
| **Insert-only** | A table that only accepts new rows. The database itself refuses to change or delete a row, for anyone |
| **Outbox / event** | A note written in the same step as a change ("a task was approved") that other modules read afterwards, so a failure in one never loses the change |
| **Job runner** | The background worker (checks every 30 s) that runs reminders, repeating tasks, the nightly summary and the monthly scorecards |
| **Confirm again (step-up)** | A second password and code check before a sensitive action (force sign-out, reveal a salary) |
| **Stand-in** | Someone covering for a person who is away, with the same review rights for that period |
| **Draft, Released, Acknowledged** | The three states of a scorecard; an employee never sees a draft |
| **Weights version** | The set of percentages a scorecard was made with; a new version never changes old scorecards |
| **Active / idle** | Mouse or keyboard used in the minute (active); five minutes or more with none (idle) |
| **Live figures** | The current month's numbers, worked out each time the screen opens, by the same calculator that makes the monthly scorecard |
