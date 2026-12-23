# Activity is recorded only between check-in and check-out

The rule: what an employee does in Aceva is recorded **from the moment they check in until they check out**. Before check-in and after check-out nothing is recorded about their work. It applies to everyone, whatever their role.

> **Update 17 December 2026: attendance sessions** (docs/ATTENDANCE-SESSIONS.md). A person can now check in and out **many
> times a day**, at any time. Recording follows **each session**: one span from each check-in to its check-out. The gaps
> between sessions are off the clock. There is no 2:00 AM close any more: a forgotten check-out is closed automatically after
> more than 30 minutes without activity, at the last activity. Rows that were replaced are marked **Replaced** below.

## What is recorded only while checked in

- screens opened, and tab changes inside a screen
- which website (browser companion) and which program (Windows helper) is in front
- the "still here" signal (mouse or keyboard used this minute)
- ordinary actions: creating, changing, approving, commenting, uploading and so on (the audit log still keeps every change, with who and when)

The check-in and the check-out request are themselves recorded. A signal that was already on its way when the person pressed Check out is kept (5 seconds of margin, not a recording period).

## What is always recorded, checked in or not

These are about safety, not about the work, so they stay:

- signing in, signing out and failed sign-ins
- refused attempts (for example opening a finance screen without access)
- views of salary, bank and payslip details
- exports, downloads and prints
- security changes (locking an account, signing someone out)
- records from connected sales tools (their time is not the person's working time)

The list lives in one place, `backend/src/activity/rules/on-the-clock.ts` (`keepsOffTheClock`). A test names every kind of record, so a new kind cannot be added without choosing a side.

## The daily summary

The active and idle minutes of a day count only the time inside attendance sessions (between each check-in and its check-out). The first login and last logout of the day stay as they are (sign-ins are always recorded). Someone who was signed in but never checked in has a summary with 0 active and 0 idle minutes.

## Special cases

| Case | What happens |
|---|---|
| Night shift (7 PM to 2 AM) | Recording runs from check-in through midnight until check-out. A session belongs to the work day of its check-in (the attendance day changes at noon), wherever its check-out falls. |
| Several sessions in a day (new, 17 December 2026) | One span per session. Activity between a check-out and the next check-in is not recorded. An open session runs on until it is closed. |
| Approved correction of check-in or check-out | The corrected times of that session are used, as everywhere in attendance (but only for records written after the correction: what was dropped earlier is not brought back). A session added by a correction counts as a span too. |
| Forgot to check out | **Replaced (17 December 2026):** ~~The day is closed at the end of working hours (the automatic close), so recording stops then. With no working hours set, recording stops 24 hours after the check-in.~~ After more than 30 minutes without activity the session is closed automatically at the last activity, so recording stops there. As a safety limit, a span that somehow stays open stops counting 24 hours after its check-in. |
| Old day that was never closed (`legacy_unclosed`) | It switches nothing on. |
| Never checks in (for example a manager who just looks things up) | Nothing is recorded about their work. Sign-ins and the always-recorded list above still are. |
| Signs in before checking in | The sign-in is recorded. The website keeps sending its signals (the "still here" signal also keeps the session alive); the server leaves out what is not allowed, and answers as usual. |

## How it works

Records are kept in a buffer and written every second. Just before writing, the server looks up the attendance sessions of everyone in the batch (one query on `attendance_sessions`, active rows only, from the day before; before 17 December 2026 it read the one day record) and keeps a record only if the moment it is **about** (not the moment it is written) lies inside one of that person's sessions, between its check-in and check-out. Code: `backend/src/activity/activity-clock-gate.service.ts` and `rules/on-the-clock.ts`. So a signal made a second before check-in is left out even if the check-in is saved before the buffer is written. The person's own request never waits for it.

If the attendance sessions table cannot be read, the records stay in the buffer and are tried again (they are never written unchecked). A record that cannot be checked after 3 tries is dropped, with an error in the log.

## Switch

`ACTIVITY_ONLY_WHEN_CHECKED_IN` in `backend/.env`: `on` (default) or `off`. `off` records whenever the person is signed in, as before. Restart the API after changing it. No database change is needed.

The automated tests of the other modules run with it `off` (their test people never check in); `backend/test/m4-on-the-clock.test.ts` runs with it `on`.

## What did not change

- Records written before this rule stay as they are.
- The audit log is unaffected.
- The website itself is unchanged apart from two sentences of help text; its "recorded" answer from the API means "received", not "kept".
