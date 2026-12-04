# Add-on: employee accounts, and the browser tab in Activity

Two additions to Module 3 (people) and Module 4 (activity). Neither changes who approves what: the Director creates
accounts, the CEO / Founder / Owner sees them and changes nothing.

## 1. Employee accounts (`/people/accounts`, menu "Employee accounts")

**What it is.** One screen with every employee's login account and where it stands: *Waiting for first sign-in*,
*Active*, *Locked*, *Closed* (the person left), the two-step login state, the last sign-in, and who created the account and when.
It never shows a password, a hash or a temporary password.

| Who | What they get |
|---|---|
| Director | The list, a **Create account** button, and "Send the welcome email again" on an account nobody has signed in to yet |
| CEO / Founder / Owner | The list only (view only). No create button, no row actions. Creating an account as the CEO is refused by the server (403) |
| HR duty | The list (they already see personal details) |
| CTO, Sales, Finance, Developers | No menu item. Opening `/people/accounts` shows "You don't have access" and the server answers 403 |

**How an account is created.** "Create account" opens the existing *Add an employee* form. Saving it makes the Emp-ID and
the login together, and emails a temporary password that must be changed at the first sign-in. Nothing about that
workflow changed: the Director creates directly (Levels 3 to 5), HR only starts a request that waits for the Director.

**Hand-check (mock mode, no server needed).** Open the website, then add `?as=ACV-0003` to the address (Director).
1. Menu *People and work* → **Employee accounts**. You see the accounts and four counters.
2. **Create account** → fill the form → save. Back on **Employee accounts** the new person is *Waiting for first sign-in*, "by Bilal Ahmed".
3. Row menu (the three dots) → **Send the welcome email again** works only for that kind of account.
4. Change the address to `?as=ACV-0001` (CEO): same list, no create button, no row action.
5. Change to `?as=ACV-0006` (developer): no menu item; the address `/people/accounts` says you don't have access.

**Hand-check (live, with the API and the database).** First apply the new migration (PowerShell, from the project folder):
`npm run db:migrate -w backend`. Then the same steps with real logins. The welcome email arrives in Mailpit.

## 2. The browser tab in Activity

**What is recorded.** Only what a web page can honestly know about its own tab, and only labels and durations:
- the **Aceva tab went to the background** for more than 10 seconds (another browser tab came up, the window was minimised,
  or another window or app has the keyboard focus), and when it **came back**, with how long it was away;
- which **tab inside a screen** the person opened (for example *Alerts* on Activity);
- from the minute heartbeats that already existed: about how long each **screen** was in front.

**What a web page cannot know by itself.** Which other website, tab or app was in front: a browser never tells a web page
that. So everything above is only about the Aceva tab. **Update:** the optional *Aceva browser companion* extension adds exactly
that (the host name of the front website, and with its Windows helper the name of the front program and its cleaned window title, nothing else): see
[BROWSER-COMPANION.md](BROWSER-COMPANION.md). The policy text is now version 2026-11.3 and says so. No page content, no titles,
no keystrokes, either way.

**Where it shows.**
| Screen | What you see |
|---|---|
| Activity → *Online now* (Director, CTO, CEO) | Current screen › open tab, and a **Tab in background · N min** badge while the Aceva tab is away |
| Activity → *Timeline* (one person, one day) | The browser events in order (under **Everything**; the **Important** view leaves them out), and a **Browser and programs** card: time away, times away, longest away, minutes per screen |
| Activity → *Search* | Filter *Action = Browser and programs* (the CEO and the Director search everyone below them) |
| Activity → *My activity* | The person's own browser events: everyone can see exactly what is recorded about them |

Browser records are **not counted as use**: leaving the tab never makes someone look active, and a record is never an "action" in the daily summary.

**Hand-check (mock mode).** `?as=ACV-0006` (developer): open *Tasks*, go to *Activity → My activity*, switch to another browser tab for
about 15 seconds, come back. *My activity* now lists "Left the Aceva tab" and "Back on the Aceva tab after N seconds away".
Then `?as=ACV-0004` (CTO) → *Activity → Online now*: some people show the **Tab in background** badge. *Timeline* → choose a person →
the **Browser and programs** card.

**Hand-check (live).** Sign in as a developer in one window and as the CTO in another. The developer opens *Tasks*, switches
to another tab for 15 seconds or more, and comes back. The CTO's *Online now* (refreshes every minute) showed the badge while the tab
was away; the timeline of the developer for today shows both events. *Minutes per screen* appear once heartbeats have arrived (one a minute).

## Checks that ran

Contracts: 42 tests. Backend: `activity-browser.test` (35), `account-status.test` (6), `m4-browser` (25 database tests),
`m3-accounts` (9 database tests). Typecheck: contracts, backend and website clean. A real-browser run (Chromium, a developer
login on the live stack) covered the accounts screen, the tab signals and the companion; please still do the hand-checks above.
The Playwright suite in `e2e/` was not run.

## Files

- Contracts: `packages/contracts/src/people.ts` (`LoginAccountView`), `activity.ts` (`browserSignalRequestSchema`, `BrowserDayView`, action `browser`)
- Database: migration `20261123090000_activity_browser_tab` (one new value of `activity_action`)
- Backend: `people/accounts.*`, `people/account-status.ts`, `activity/rules/activity-browser.ts`, `activity/activity.service.ts`, `activity/activity.controller.ts`
- Website: `features/people/components/accounts-screen.tsx`, `hooks/use-browser-signals.ts`, `lib/telemetry.ts`, the Online and Timeline panels
