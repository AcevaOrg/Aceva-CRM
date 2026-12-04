# Activity is recorded only between check-in and check-out

The rule: what an employee does in Aceva is recorded **from the moment they check in until they check out**. Before check-in and after check-out nothing is recorded about their work. It applies to everyone, whatever their role.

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

The active and idle minutes of a day count only the time between check-in and check-out. The first login and last logout of the day stay as they are (sign-ins are always recorded). Someone who was signed in but never checked in has a summary with 0 active and 0 idle minutes.

## Special cases

| Case | What happens |
|---|---|
| Night shift (7 PM to 2 AM) | Recording runs from check-in through midnight until check-out. The shift belongs to the day it started. |
| Approved correction of check-in or check-out | The corrected times are used, as everywhere in attendance (but only for records written after the correction: what was dropped earlier is not brought back). |
| Forgot to check out | The day is closed at the end of working hours (the automatic close), so recording stops then. With no working hours set, recording stops 24 hours after the check-in. |
| Never checks in (for example a manager who just looks things up) | Nothing is recorded about their work. Sign-ins and the always-recorded list above still are. |
| Signs in before checking in | The sign-in is recorded. The website keeps sending its signals (the "still here" signal also keeps the session alive); the server leaves out what is not allowed, and answers as usual. |

## How it works

Records are kept in a buffer and written every second. Just before writing, the server looks up the attendance record of everyone in the batch (one query) and keeps a record only if the moment it is **about** (not the moment it is written) lies between that person's check-in and check-out. So a signal made a second before check-in is left out even if the check-in is saved before the buffer is written. The person's own request never waits for it.

If the attendance table cannot be read, the records stay in the buffer and are tried again (they are never written unchecked). A record that cannot be checked after 3 tries is dropped, with an error in the log.

## Switch

`ACTIVITY_ONLY_WHEN_CHECKED_IN` in `backend/.env`: `on` (default) or `off`. `off` records whenever the person is signed in, as before. Restart the API after changing it. No database change is needed.

The automated tests of the other modules run with it `off` (their test people never check in); `backend/test/m4-on-the-clock.test.ts` runs with it `on`.

## What did not change

- Records written before this rule stay as they are.
- The audit log is unaffected.
- The website itself is unchanged apart from two sentences of help text; its "recorded" answer from the API means "received", not "kept".
