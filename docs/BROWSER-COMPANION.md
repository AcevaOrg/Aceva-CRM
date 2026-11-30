# Aceva browser companion (and its Windows helper)

A small browser extension (Chrome or Edge) that lets Activity show **which website was in front**, and, with an optional
Windows helper, **which program was in front and what its window was titled**, while someone is signed in to Aceva. Without it, a web page cannot see other
tabs or programs at all: browsers do not allow it.

It lives in [`browser-extension/`](../browser-extension/). Plain JavaScript and one small C# file, nothing to download.

## What it records, and what it never does

| Recorded | Never |
|---|---|
| The **name of the website** in front, for example `github.com` (host name only) | The page address after the name, the page **title**, the page content, anything typed |
| With the Windows helper: the **name of the program** in front, for example `Microsoft Excel`, and the **title of its window**, for example `Budget 2026.xlsx - Excel` (cleaned, see below) | The **content** of any window, the screen, the keyboard, the mouse, the clipboard, files |
| | **Page titles of websites**: a browser's window title is the page title, so browsers (Chrome, Edge, Firefox, Brave, Opera, Vivaldi, Safari) have **no title recorded at all**, and neither do **password managers** (KeePass, 1Password, Bitwarden, LastPass, Dashlane, Enpass, NordPass, and any program with "password" in its name) |
| That a browser page that is not a website (new tab, settings), or no program (the screen is locked), was in front | **Private (incognito) windows**: reported as "not a website" |
| How long each stretch lasted (from the next report and the one-a-minute heartbeats Aceva already has) | Anything while **no signed-in Aceva tab** is open: nothing is sent, and the helper is not even running |

The server enforces the same limits: a report with an address, a path, a port, a page title, a path-like or sentence-like program
name, or any extra field is refused (400). A quick look at another site or program (under 4 seconds) is not reported.

**How a window title is cleaned.** A title often holds a document name and sometimes an email subject, so before it is stored
(first by the helper, and again by the server for everything it receives, so a changed helper cannot get round it):
web links become `[link]`, email addresses `[email]`, and any number of eight or more digits (a phone, card or ID number, also
with spaces or dashes inside) `[number]`; control characters are removed, spaces collapsed, and the title is cut to 150
characters. Browsers and password managers get no title at all. **This hides only those patterns.** A name in a title, such
as `Salary Ahmed Khan.xlsx` or `Letter to Acme Ltd.docx`, is recorded as it is. If that is more than you want, install with
`-WithoutWindowTitles` (below) and only program names are reported.

**What this is not.** It is not screen recording, a screenshot tool, a keystroke logger, or a reader of messages or files. Those
were considered and are not built, because the tracking policy employees accept says they are never recorded and because they
would also capture passwords, banking and private messages.

## How it works

```
Windows helper ─> extension (background) <─ browser tabs
 which program     reads only the host name     which site is in front
 is in front       of the front site
        └───────────────────┬───────────────────────┘
                            v
        the signed-in Aceva tab (over the person's own session) ──> Aceva server
                                   action "browser": "In front: github.com", "In front: Microsoft Excel (a program on the computer)"
```

- The extension holds **no password, no token and no server address** and contacts no server itself. It passes names to an
  open Aceva tab (a window message), and that tab sends them with the person's own session, like the other activity signals.
  If no Aceva tab is signed in, the report is dropped.
- The **Windows helper** is started by the browser (the browser's own "native messaging") only while a signed-in Aceva tab is
  open, and is stopped within about 30 seconds when there is none, or when the browser closes. It is not a service, it does not
  start with Windows, it has no network access, and only this extension (by its fixed ID) may start it.
- It reads only the pages of the addresses listed in `browser-extension/manifest.json` (`content_scripts[0].matches`), which
  are the Aceva site addresses, and the host name of the front tab (permission `tabs`).
- The reports are stored as `activity_events` of action `browser`, insert-only like all tracking data.

## Where it shows

| Screen | What you see |
|---|---|
| Activity → *Online now* (Director, CTO, CEO) | A badge **On github.com · 5 min**, or **In Microsoft Excel: Budget 2026.xlsx - Excel · 5 min** when a program other than a website is in front |
| Activity → *Timeline* (one person, one day) | The **Browser and programs** card gains **Websites in front** and **Programs in front** (minutes each, longest first, with the window titles seen inside each program and their minutes), and the event list has "In front: …, window title: …" lines |
| Activity → *Search* | Filter *Action = Browser and programs* lists the reports |
| Activity → *My activity* | The person's own **Browser companion** card: *Connected* or *Not installed*, the Windows helper's state, the last report of each, and all reports in the list |
| The extension's toolbar icon | A popup: connected or not, the site in front, the helper's state. The badge **ON** shows while it is reporting |

Nothing here is a sign of use: reports never keep a session alive, and they are not "actions" in the daily summary.

## Install on one computer (testing)

1. Chrome or Edge, version 110 or later, on Windows. Open `chrome://extensions` (Edge: `edge://extensions`).
2. Turn on **Developer mode**, press **Load unpacked**, choose the folder `browser-extension`.
3. For programs too, run (PowerShell, no administrator needed):
   `powershell -ExecutionPolicy Bypass -File browser-extension\windows-helper\install.ps1`
   It builds the helper from `AcevaCompanionHost.cs` (about 200 lines, readable in a few minutes) with the C# compiler that
   comes with Windows, puts it in `%LOCALAPPDATA%\Aceva\CompanionHelper`, and registers it for Chrome and Edge for this Windows
   user only. Restart the browser.
4. Open Aceva and sign in. **Activity → My activity → Browser companion** says *Connected* and *Windows helper: connected*.

To remove the helper: `powershell -ExecutionPolicy Bypass -File browser-extension\windows-helper\uninstall.ps1`.

**Window titles on or off.** Titles are on by default. To report program names only, install with `-WithoutWindowTitles`
(`install.ps1 -WithoutWindowTitles`): the helper then reads no title at all. Run `install.ps1` again without the switch to turn
titles back on. (It is one file, `no-window-titles`, next to the helper in `%LOCALAPPDATA%\Aceva\CompanionHelper`.)

Aceva's address: the manifest lists `http://localhost:3000/*` and `http://127.0.0.1:3000/*`. For the real site, add its address to
`content_scripts[0].matches` in `browser-extension/manifest.json` (for example `"https://aceva.example.com/*"`) and reload the
extension. Only the addresses in that list are ever read.

The extension's ID is fixed by the `key` in `manifest.json` (`cdhabffohblknlpmlkanedcgginhapdi`), because the browser only lets a
helper be started by an extension named in its registration. If you publish the extension under another ID, pass it:
`install.ps1 -ExtensionId <new id>`.

## Roll-out to every employee (not done here)

"Load unpacked" is for testing. For the team the browser must install the extension the same way on every work computer:
publish it (Chrome Web Store *unlisted*, or your own update address) and force-install it with the browser's enterprise policy
(`ExtensionInstallForcelist` for Chrome and Edge, through Group Policy or the admin console). Run `install.ps1` on each computer
too (a start-up or logon script, as the signed-in user). Employees cannot remove a force-installed extension. That is a company
decision about work computers, and it needs the policy step below first.

## The policy, and telling people (decision for you)

The tracking policy employees accepted said other websites and apps are never recorded. With the companion that is no longer
true, so the text is now **version 2026-11.3**: with the companion the *name* of the front website is recorded, with the
Windows helper the *name* of the front program and the *title* of its window (links, emails and long numbers hidden; none for
browsers and password managers), and it says what is never recorded (page titles, addresses, the content of windows, typing,
private windows). Window titles are the most personal thing in this list (document names, sometimes names of people or
customers), so the written notice to staff matters most for them.

**The system does not yet ask people to accept a changed policy again**: the version is stored when someone accepts it at
first login, but nothing compares it later. Before turning this on for staff, tell them in writing (and let them read the
policy in *Activity → Fair use*). If you want a screen that asks everyone to accept 2026-11.3 again, that is a separate small
piece of work.

## Limits (be honest with yourself about them)

- **Chrome and Edge only** (Chromium, version 110 or later); the helper is **Windows only**. Not Firefox, Safari, Mac, Linux or phones.
- **Self-reported.** A person can remove the extension or the helper; Activity then shows *Not installed* for them. Nothing here
  is tamper-proof (the heartbeats and screens are self-reported in the same way).
- A program is named as it names itself: `Google Chrome` is a program too (the website list says which site), and a Store app
  such as Calculator may appear as `Windows app`. Beyond the window title it cannot say what a program is *doing*.
- A title is only as informative as the program makes it: some programs show no title, others show a lot (a terminal may show the
  folder or command). Titles that change while a program stays in front (a document being edited, a progress bar) are sent at
  most every 5 seconds.
- Hiding links, emails and long numbers is pattern-based and cannot know what is private: **names, projects and customers in a
  title are kept**.
- With **two Aceva tabs** open, both may report on first load, so an item can be listed twice for a moment. One tab is the normal case.
- Time per site or program is **approximate**: from one report to the next, up to the last one-a-minute heartbeat.

## Hand-check

1. Install both parts (above). Sign in as a developer. *My activity → Browser companion → Connected, Windows helper: connected*.
2. Switch between programs (a document, a chat window, the browser), staying on each about 10 seconds, then come back to Aceva.
3. *My activity* lists "In front: Microsoft Excel (a program on the computer), window title: Budget 2026.xlsx - Excel", "In front: github.com",
   and so on. The browser line has no title. Put an email address or a 10-digit number in a document's name: it shows as `[email]` / `[number]`.
4. As the CTO or the Director: *Activity → Timeline* → that person → **Browser and programs** → *Programs in front*. *Online now*
   shows the **In …** or **On …** badge while the person is elsewhere.
5. Lock the screen (Windows + L) for a minute: "In front: no program (the screen is locked, or a system window)".
6. Sign out of Aceva (or close the Aceva tab): within about 30 seconds the helper is gone from Task Manager (`AcevaCompanionHost.exe`).

## Tests

- `npm run test:extension` (14): which addresses become a host name, which never do, private windows; what counts as a program name; and the
  helper itself (built and run): names of real programs, name cleaning, the browser message format, only `type`, `app` and a cleaned
  `title` ever sent, no title for browsers and password managers, the `no-window-titles` switch, that it exits when the browser
  closes the pipe, and that the helper and the server clean a title in exactly the same way (14 sample titles through both).
- `backend/test/m4-browser.test.ts` (14 new database tests): wording, refusal of addresses, paths and titles in a program's *name*, the day's
  minutes per site and per program and per window title, online now, cleaning and dropping of titles, the separate limits.
  `backend/src/activity/rules/activity-browser.test.ts` (18 new) and `packages/contracts` (3 new, with the title rules).
- Real browser (Chromium 158, the extension loaded, a developer login, real tab switches to made-up host names): the Aceva tab
  really became hidden, the sites and the left/back records arrived in order, a 2-second look was not recorded, no title,
  path or port reached any record, the day showed minutes per site, the popup and the signed-out state were right.
- Real browser with the helper (installer → browser starts the helper → program name recorded → shown in the person's day → helper
  stopped when no signed-in Aceva tab is open → started again → stopped when the browser closed → uninstaller): 12 checks, all passed.
  With titles, the same real-browser run recorded a real window titled `Budget 2026 for someone@example.com 12345678 https://bank.example/x`
  as `window title: Budget 2026 for [email] [number] [link]`, Visual Studio Code with its real window title, and Chrome with none.
  **Not tested for real:** the lock screen, and deliberate switching between many programs (the test window cannot take the Windows
  foreground at will). Name resolution for other programs was tested directly against real running processes (Explorer, Node,
  PowerShell, Visual Studio Code, Chrome).

## Files

- `browser-extension/`: `manifest.json`, `background.js`, `content.js`, `lib.js` (+ `lib.test.mjs`), `popup.html`, `popup.js`, `icons/`
- `browser-extension/windows-helper/`: `AcevaCompanionHost.cs`, `build.ps1`, `install.ps1`, `uninstall.ps1`, `host.test.mjs`
- Contracts: `packages/contracts/src/activity.ts` (`siteHostSchema`, `appNameSchema`, the `site` and `app` kinds, `BrowserDayView.sites/apps`, `OnlineSessionView.site/app`)
- Backend: `activity/rules/activity-browser.ts`, `activity/activity.service.ts` (own limit of 20 a minute each for sites and programs)
- Website: `lib/companion.ts`, `hooks/use-browser-signals.ts`, `lib/telemetry.ts`, the Online, Timeline and My activity panels, `features/auth/policy.ts`
