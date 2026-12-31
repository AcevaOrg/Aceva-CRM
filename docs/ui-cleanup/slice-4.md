# Slice 4: Pop-ups and messages, Attendance and Leave

Text cleanup on branch `ui-cleanup-hours-behind`, 29 December 2026. Line numbers are the line in the last commit (HEAD) before the change.

**Counts:** 14 removed, 8 shortened, 12 kept and listed below for review. 4 code line(s) changed only because their text was removed (unused import or variable).

## Changed text

| File:line (before) | Change | Before | After |
|---|---|---|---|
| frontend/src/components/shared/dialogs.tsx:230 | SHORTENED | `{req.description ?? "A reason is required. It is saved with the change and in the audit log."}` | `{req.description ?? "Saved in the audit log."}` |
| frontend/src/features/attendance/components/attendance-screen.tsx:25 | REMOVED | `title="Attendance" description="Check in and out at any time, see your sessions and hours, and fix a wrong or missed entry."` | `title="Attendance"` |
| frontend/src/features/attendance/components/corrections-panel.tsx:117 | REMOVED | `description="The Director approves every correction (or the Director's stand-in while the Director is away); the CEO / Founder / Owner approves only the Director's own. Managers and the CEO / Founder / Owner see their team's requests, view only."` | `description="The Director approves; the CEO / Founder / Owner approves the Director's own."` |
| frontend/src/features/attendance/components/corrections-panel.tsx:140 | SHORTENED | `description="Open a day in My attendance to ask for a correction: pick the session to fix, or add a missing session (both times). The attendance day changes at 12:00 noon, so times from 12:00 AM to 11:59 AM belong to the morning after that day."` | `description="Open a day in My attendance. 12:00 AM to 11:59 AM means the next morning."` |
| frontend/src/features/attendance/components/leave-screen.tsx:149 | REMOVED | `title="Leave" description="Request time off, see your balance and who's away."` | `title="Leave"` |
| frontend/src/features/attendance/components/leave-screen.tsx:107 | SHORTENED | `description="The person's manager approves first; Development leave then goes to the Director. Only the Director's own leave goes to the CEO / Founder / Owner. Nobody approves their own leave."` | `description="Manager first, then the Director for Development. The Director's own goes to the CEO."` |
| frontend/src/features/attendance/components/leave-screen.tsx:70 | REMOVED | `description="Everyone below you in the reporting line. You decide only the steps waiting for you; the rest are view only."` | `description="You decide only the steps waiting for you; the rest are view only."` |
| frontend/src/features/attendance/components/team-attendance.tsx:106 | REMOVED | `<SectionTitle title="Today" description="Who is at work now (a session is open), the first check-in next to the first login from activity tracking, and the hours worked so far." />` | `<SectionTitle title="Today" />` |
| frontend/src/features/attendance/components/team-attendance.tsx:112 | REMOVED | `description={`${isCurrent ? "Working days so far this month. " : ""}Hours are the sum of each day's closed sessions; the regular hours of each day (now ${regular}) count as regular, the rest as additional (information only).`}` | — |
| frontend/src/features/attendance/components/team-attendance.tsx:67 | SHORTENED | `hint={holiday ? `${holiday.name} today` : "no check-in"}` | `hint={holiday ? `${holiday.name} today` : undefined}` |
| frontend/src/features/attendance/components/team-attendance.tsx:68 | REMOVED | `accent="var(--zone-finance)" hint="approved leave" />` | `accent="var(--zone-finance)" />` |
| frontend/src/features/attendance/components/team-attendance.tsx:73 | REMOVED | `} Nobody is marked late or absent today; check-ins are still recorded with their hours.` | `} Nobody is marked late or absent.` |
| frontend/src/features/attendance/components/day-sheet.tsx:268 | SHORTENED | `? `The attendance day changes at noon: times from 12:00 AM to 11:59 AM belong to the morning after ${formatDate(day.date)}, so 1:30 AM is the night of this day.` : "Type the times as they were on the clock. The server places them on this day with the working hours that applied then, and checks their order."}` | `? `Times from 12:00 AM to 11:59 AM belong to the morning after ${formatDate(day.date)}.` : "Type the times as they were on the clock."}` |
| frontend/src/features/attendance/components/day-sheet.tsx:278 | SHORTENED | `<Info className="mt-0.5 size-4 shrink-0" /> Corrections are approved by the Director (the Director&apos;s own by the person above). As CEO / Founder / Owner there is no one above you, so this record stays as it is.` | `<Info className="mt-0.5 size-4 shrink-0" /> No one is above the CEO / Founder / Owner to approve a correction, so this stays.` |
| frontend/src/features/attendance/components/leave-calendar.tsx:34 | SHORTENED | `Approved leave is solid; waiting requests are faded. A warning marks task deadlines during leave.` | `Solid: approved. Faded: waiting. A warning marks task deadlines during leave.` |
| frontend/src/features/attendance/components/request-leave-sheet.tsx:92 | SHORTENED | `"As CEO / Founder / Owner there is no one above you, so your leave is recorded straight away."` | `"No one is above you, so your leave is recorded straight away."` |
| frontend/src/features/attendance/components/my-attendance.tsx:20 | code (follows a removal) | `import { HowCheckInWorks } from "./how-check-in-works";` | — |
| frontend/src/features/attendance/components/my-attendance.tsx:70 | code (follows a removal) | `<HowCheckInWorks />` | — |
| frontend/src/features/attendance/components/my-attendance.tsx:14 | code (follows a removal) | `import { useRegularMinutes, useWorkHours } from "../check-in-state";` | `import { useWorkHours } from "../check-in-state";` |
| frontend/src/features/attendance/components/my-attendance.tsx:53 | code (follows a removal) | `// The regular hours of a day under today's schedule (each day keeps the value fixed at its first check-in). const regular = hoursMinutes(useRegularMinutes());` | — |
| frontend/src/features/attendance/components/my-attendance.tsx:75 | REMOVED | `hint="approved leave" icon={<Palmtree />}` | `icon={<Palmtree />}` |
| frontend/src/features/attendance/components/my-attendance.tsx:80 | REMOVED | `hint="closed sessions this month" icon={<Hourglass />}` | `icon={<Hourglass />}` |
| frontend/src/features/attendance/components/my-attendance.tsx:81 | REMOVED | `hint={`the regular hours of each day (now ${regular})`} icon={<Clock />}` | `icon={<Clock />}` |
| frontend/src/features/attendance/components/my-attendance.tsx:90 | REMOVED | `<p className="text-[13px] text-muted-foreground">Click a day to see its details. If a past day is wrong or missing, you can ask for a correction there.</p>` | — |
| frontend/src/features/attendance/components/my-attendance.tsx:145 | REMOVED | `<p className="text-[13px] text-muted-foreground">Worked time is the sum of the day&apos;s closed sessions. The regular hours of each day (now {regular}, fixed for a day at its first check-in) count as regular; anything above is additional, for information only. The same rule applies on weekends and holidays.</p>` | — |
| frontend/src/features/attendance/components/how-check-in-works.tsx:1-47 | REMOVED | The whole "How attendance works" box: "Check in any time", "Official hours decide late and absent", "Regular and additional hours", "Check out" (four paragraphs) | — (file deleted; it was used only on My attendance) |

## Notes for the owner

- The "How attendance works" box is deleted, as approved. Its important facts stay elsewhere: the late cut-off on the Late days card, the automatic check-out on the check-in card and on the "Checked out automatically" card, the noon rule on Corrections and in the correction form.
- My attendance was edited while another builder works on the new Hours Behind cards in the same file. Only helper text was removed there; the file was re-read just before the edit. The hint under "Worked" was removed; that card itself is the other builder's to move.
- Corrections, Team requests: the stand-in detail and "view only" note left the heading (plan text). Every request card still says "View only. <name> approves it." when you can't decide it.
- The shared Reason pop-up's default line is now "Saved in the audit log." Screens that pass their own line keep it.

## Kept (when in doubt, kept)

- dialogs.tsx: "Confirm it's you" text, "Enter your password…", the "Confirmed · <action>. This action is logged." message (security).
- dialogs.tsx: Export pop-up: row count, watermark box, "The server writes your Emp-ID and the time into the file…", "This export is saved in activity tracking and the audit log.", "This screen cannot make an export file yet, so nothing is saved, downloaded or logged." and the export messages (security, why you can't).
- Check-in card: all text, as the plan says.
- My attendance cards: "of N working days this month", "checked in after <time>", absent count / "no absences", "above that · information only", "after 30 minutes without activity".
- My attendance: "No sessions this month yet." and the month totals line under Hours by day.
- Corrections: "Correction approved · The day was updated; the original is kept in history.", the reject reason line "Tell the employee why. The original record stays as it was.", both empty-screen texts.
- Day sheet: "<name> approves it. The original stays on record.", "There is no session on this day: give both times to add the missing one.", "Today can't be corrected yet. Use the check-in card; corrections are for past days.", message "The original record is kept next to your request."
- Leave: "Waiting requests are held from your balance until they're decided.", "Weekends and public holidays aren't counted.", deadline clash box and "Ask whoever assigned them for an extension, or finish them before you go.", "No yearly limit. Finance decides any deduction in payroll.", balance after approval, "The employee sees your reason."
- Leave empty screen "Plan time off early so your team can cover your tasks." (empty-screen advice; kept when in doubt).
- Who's away: "Deadline warnings" line "Task deadlines that fall while the person is away." (explains a heading that is not obvious).
- Team: "a session is open · N checked out", "after <time>", holiday name under Not in yet, "No login yet", every column name and tooltip, "Worked (closed sessions)".
- Demo-mode error in features/attendance/api.ts ("Corrections are approved by the Director…"): an error message, not changed.

## Tests changed

None. No unit or browser test checks the changed sentences.

## Checks run

- `npx vitest run src/features/attendance src/lib/company-day-guard.test.ts src/components/ui/hint-text.test.ts`: 6 files, 64 tests passed (check-in, sessions, late-in-hours sentences unchanged).
- `npx tsc --noEmit -p tsconfig.json`: exit 0, no errors.
- `npx eslint src/components/shared/dialogs.tsx src/features/attendance/components`: exit 0, no problems.
- Not run (by instruction): full frontend suite, Playwright (`m6-live`, `m7-live`), click-through. `m6-live` and `m7-live` check none of the changed text.

## Review fixes (30 Dec, Hours Behind work)

- my-attendance.tsx:142: the month total next to "Hours by day" now reads "... (closed sessions)". It sums stored day totals, while the "Total hours this month" card adds the running session.
- team-attendance.tsx: "Behind (month)" header has a tooltip: "Includes a running session. This month counts up to today; past months count in full." (backend `teamBehind`).
- attendance/api.ts (demo mode): the hours input for a past month now stops at the month's end, not today.
- packages/contracts/src/attendance-hours.test.ts: H6 `test.each` rows reordered so the test names show the required minutes, not "NaN minutes". Same three cases and expectations.
- `weekdaysLabel` (attendance/logic.ts) is used only by its own test now. Left in place: harmless and tested.
