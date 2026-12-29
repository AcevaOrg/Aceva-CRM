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

## It switches on by itself

Once the extension is added (and the Windows helper installed, for programs), nobody has to switch anything on. It
connects whenever **anyone** signs in to Aceva in that browser:

- on sign-in, without reloading the page;
- again when another person signs in after a sign-out, including the program already in front;
- in Aceva tabs that are already open when the extension is added or updated.

It reports to whoever is signed in, and nothing when no Aceva tab is signed in. Added once means: once per computer and per
browser profile for the extension, and once per Windows account for the helper. It does not work in private (incognito)
windows. If someone turns the extension off, it stays off until they turn it on again; then refresh the Aceva page once.

## Where it shows

| Screen | What you see |
|---|---|
| Activity → *Online now* (Director, CTO, CEO) | A badge **On github.com · 5 min**, or **In Microsoft Excel: Budget 2026.xlsx - Excel · 5 min** when a program other than a website is in front |
| Activity → *Timeline* (one person, one day) | The **Browser and programs** card gains the **Websites** and **Programs** tabs (minutes each, longest first; the window titles seen inside a program, with their minutes, open from the line under it), and the event list has "In front: …, window title: …" lines under **Everything** |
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

To check a computer without changing anything: `powershell -ExecutionPolicy Bypass -File browser-extension\windows-helper\doctor.ps1`
(prints OK or PROBLEM for the registration, the program, the browser's extension and whether the helper is running now).

**64-bit and 32-bit Windows.** The same files work on both (Windows 10 or later, which Chrome 110 needs anyway).
- `build.ps1` makes the helper as "any CPU" (`-Platform anycpu`, the default): one file that Windows runs as a 64-bit program on
  a 64-bit Windows and as a 32-bit program on a 32-bit Windows. `-Platform x86` or `x64` exist only for testing. A 32-bit build
  still names 64-bit programs (it asks Windows for the program's file, not for its modules).
- `install.ps1` and `uninstall.ps1` may be run from a 64-bit or a 32-bit PowerShell window. They find a running helper through
  Windows' process list (a 32-bit window cannot read where a 64-bit program lives with `Get-Process`), and with `-AllUsers` they
  install to the real `C:\Program Files` and write the registration into both registry views of a 64-bit Windows.
- Chrome and Edge may be 64-bit or 32-bit builds; one registration serves both. Windows on ARM is not tested.

**Window titles on or off.** Titles are on by default. To report program names only, install with `-WithoutWindowTitles`
(`install.ps1 -WithoutWindowTitles`): the helper then reads no title at all. Run `install.ps1` again without the switch to turn
titles back on. (It is one file, `no-window-titles`, next to the helper in `%LOCALAPPDATA%\Aceva\CompanionHelper`.)

Aceva's address: the manifest lists `https://flow.acevatech.com/*` and, for testing, `http://localhost:3000/*` and
`http://127.0.0.1:3000/*`. If the site moves, change `content_scripts[0].matches` in `browser-extension/manifest.json` and
reload (or publish a new version of) the extension. Only the addresses in that list are ever read.

The extension's ID is fixed by the `key` in `manifest.json` (`cdhabffohblknlpmlkanedcgginhapdi`), because the browser only lets a
helper be started by an extension named in its registration. If you publish the extension under another ID, pass it:
`install.ps1 -ExtensionId <new id>`.

## Getting it into everyone's Chrome

**No website can install an extension, Aceva included.** Signing in cannot download it into Chrome: Chrome does not allow
it (Google [ended installing from websites](https://developer.chrome.com/docs/extensions/mv2/inline-faq) in 2018). There
are two ways that do work, and both need the extension published first. "Load unpacked" above is only for testing.

| | Company computers | Any other computer |
|---|---|---|
| How | IT runs one script per computer; the helper is installed for every account and Chrome adds the extension **by itself** | After sign-in Aceva **asks** the person to add it |
| Clicks for the person | None | One button in Aceva, then the store's own "Add to Chrome" and "Add extension" |
| Can they remove it? | No | Yes |

### Step 1: publish it once (Chrome Web Store, "Unlisted")

The texts to paste into the store, field by field, are in
[`browser-extension/rollout/store-listing.md`](../browser-extension/rollout/store-listing.md).

1. Register a Chrome Web Store developer account with the company's Google account
   ([one-time fee](https://developer.chrome.com/docs/webstore/register)).
2. Make the upload file: `powershell -ExecutionPolicy Bypass -File browser-extension\rollout\package.ps1`. The zip appears
   in `browser-extension\dist\`. It has only the real site address and no development files.
3. Upload it in the developer dashboard. Set visibility to **Unlisted**: it does not appear in the store's search, but
   [anyone with the link can install it](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution). It goes
   through Google's review like any other. Say what it records, give the company's privacy notice, and explain why it needs
   `tabs` (the front site's name), `nativeMessaging` (the Windows helper), `scripting` and the Aceva address (to connect to
   an Aceva tab that is already open when it is added).
4. Note the **Item ID** and the store link. The published ID will differ from the testing ID in `manifest.json`. To use
   [one ID for both](https://developer.chrome.com/docs/extensions/reference/manifest/key), copy the public key from the
   dashboard (Package, View public key) into `"key"` in `manifest.json`. Then set that ID as the default `-ExtensionId` in
   `windows-helper\install.ps1`, or pass it each time, or the Windows helper will not start for the published extension.

### Step 2a: company computers (everything installs by one setup)

In a PowerShell opened with **Run as administrator**, once on each computer, with the whole `browser-extension` folder
available:

`powershell -ExecutionPolicy Bypass -File browser-extension\rollout\setup-company-pc.ps1 -ExtensionId <Item ID>`

It does two things for **every Windows account** on the computer, and nobody there has to do anything afterwards:

1. Installs the **Windows helper** under `Program Files` (where only an administrator can change it) and registers it for
   Chrome and Edge (`windows-helper\install.ps1 -AllUsers`). Add `-WithoutWindowTitles` for program names only.
2. Sets Chrome's company policy `ExtensionInstallForcelist`, changing only Aceva's own entry, so Chrome **adds the
   extension by itself** (`rollout\force-install.ps1`). Chrome will show "Managed by your organisation".

Restart Chrome. `-WhatIf` says what it would do, `-Remove` takes both off. Many computers need not be visited one by one
if the company manages them: the same command can run as a computer start-up script through Group Policy, or through
Intune.

**Try one computer first.** `chrome://policy` must list the entry without an error, and `chrome://extensions` must show the
companion. The scripts have been tried on temporary test places only, never on the real Chrome policy or installed for all
accounts, because the extension is not published yet and that needs an administrator. Google restricts forced installs from outside the Web Store to managed computers; whether a computer
that is not managed accepts this registry setting for a Web Store extension could not be confirmed from Google's pages. If
your test computer refuses it, enrol the computers in Google's browser cloud management (Chrome Enterprise Core) and add
the same extension to the force-install list in its admin console.

**Edge:** the script is for Chrome. On Windows computers outside a company domain, Edge force-installs
[only extensions from the Edge Add-ons store](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/extensioninstallforcelist),
so it would also have to be published there. People on Edge can still add it from the prompt below.

### Another way: installed when an employee signs in to Chrome

Signing in to **Aceva** cannot install anything. Signing in to **Chrome** with a company-managed Google account can: a
force-install set for users in the Google Admin console
[applies to them on any device](https://support.google.com/chrome/a/answer/2657289) (Windows included; not for personal
Gmail accounts). No script is needed on the computer for the extension.

1. Publish the extension (step 1).
2. Have Google Workspace, or sign up for **Cloud Identity Free**
   ([it includes user policies](https://docs.cloud.google.com/identity/docs/editions)), and **verify the company domain**.
   The free sign-up covers 50 users. Google's pages require only the domain check; they do not say email must move.
3. Create a managed account for each employee.
4. In the Admin console, turn on Chrome browser management, then **Devices > Chrome > Apps & extensions > Users &
   browsers**, add the extension by its Item ID, set **Installation policy** to
   [**Force install**](https://support.google.com/chrome/a/answer/6306504), and save.
5. **Try one employee first.** Google's pages do not say outright that an *Unlisted* extension can be force-installed.

This installs the extension only, **never the Windows helper**: for program names, a computer still needs
`setup-company-pc.ps1` or `windows-helper\install.ps1`. Tell employees that the company manages the Chrome they sign in to
with their work account. None of this has been tried yet.

### When people use their own computers (this company, as of December 2026)

- **Do not run `setup-company-pc.ps1` or `force-install.ps1`** on them: those settings apply to the whole computer, every
  Chrome profile included.
- **Websites only, in a separate work profile.** Each person makes a work profile in Chrome, adds the extension there (the
  Add button, or the force-install through a work Google account above) and uses Aceva and work sites in it. A Chrome
  extension sees only the profile it is in, so browsing in a personal profile is not reported by name (this has not been
  tested with two profiles). Close Aceva, or sign out, when not working.
- **Do not require the Windows helper.** It sees the program in front on the **whole computer**, personal ones included,
  with window titles, which can show names of friends or private documents. If someone agrees to it in writing, install it
  with `-WithoutWindowTitles`.
- Get each person's written agreement before turning either on.

### Step 2b: the question after sign-in

Set `NEXT_PUBLIC_COMPANION_STORE_URL` to the store link in the website's environment and **rebuild the website** (the value
is built in). Then anyone who signs in with desktop Chrome or Edge, and whose browser does not have the companion, sees a
bar that says what it records, with one button: **Add to Chrome** (or **Add to Edge**). It opens the store page. The bar
stays until the companion is added and then goes away by itself: a newly added companion connects to the Aceva tabs that are
already open (for this it has the `scripting` permission, and access to the Aceva addresses only), so nobody has to reload.
It does not stop anyone using Aceva. It never appears on phones, Firefox or Safari, when the setting is empty, or where the
companion already answers (including computers from step 2a). Only Chrome Web Store and Edge Add-ons links are accepted.

### Before you do either

- **Only company computers** get the forced install. Never run the script on someone's own computer.
- **Tell staff in writing first.** A forced install is no longer optional, and window titles can show names and customers
  (see the policy section below).
- **The Windows helper cannot be installed by a website or by Chrome.** On company computers step 2a installs it. On any
  other computer it is installed only if its owner chooses to run `windows-helper\install.ps1` (no administrator needed);
  without it only website names are recorded.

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
4. As the CTO or the Director: *Activity → Timeline* → that person → **Browser and programs** → the *Programs* tab. *Online now*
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

- `browser-extension/rollout/`: `package.ps1` (the Web Store zip), `setup-company-pc.ps1` (company computers: helper and
  extension together), `force-install.ps1` (the extension part)
- Website, the question after sign-in: `lib/companion-install.ts` (+ `companion-install.test.ts`), `components/layout/companion-prompt.tsx`.
  The bar itself has not been seen in a real browser. That a newly added companion connects to a page already open has been
  checked in a real browser (Chromium, with a stand-in page), and in `browser-extension/background.test.mjs`.
- `browser-extension/`: `manifest.json`, `background.js`, `content.js`, `lib.js` (+ `lib.test.mjs`), `popup.html`, `popup.js`, `icons/`
- `browser-extension/windows-helper/`: `AcevaCompanionHost.cs`, `build.ps1`, `install.ps1`, `uninstall.ps1`, `doctor.ps1`, `host.test.mjs`
- Contracts: `packages/contracts/src/activity.ts` (`siteHostSchema`, `appNameSchema`, the `site` and `app` kinds, `BrowserDayView.sites/apps`, `OnlineSessionView.site/app`)
- Backend: `activity/rules/activity-browser.ts`, `activity/activity.service.ts` (own limit of 20 a minute each for sites and programs)
- Website: `lib/companion.ts`, `hooks/use-browser-signals.ts`, `lib/telemetry.ts`, the Online, Timeline and My activity panels, `features/auth/policy.ts`

## Working in other tools (version 1.1.0)

While one of the work tools is in front and the computer has been used in the last 5 minutes, the companion tells the open Aceva page once a minute "still working". The page counts that as use, so the person is neither signed out nor checked out automatically. The message says nothing about what is in front.

- Websites: Salesforce, HubSpot, Apollo, Private Mail, GitHub, VS Code for the web, Visual Studio and Claude (the list is `WORK_SITES` in `browser-extension/lib.js`).
- Programs (needs the Windows helper): Visual Studio, VS Code, GitHub Desktop, Claude, Outlook, Thunderbird.
- An Aceva tab must stay open and signed in, and each computer needs companion 1.1.0 or later.
