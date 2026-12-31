# Slice 6: People, Access, Sign-in, My account

Text cleanup on branch `ui-cleanup-hours-behind`, 29 December 2026. Line numbers are the line in the last commit (HEAD) before the change.

**Counts:** 18 removed, 11 shortened, 11 kept and listed below for review. 1 code line(s) changed only because their text was removed (unused import or variable).

## Changed text

| File:line (before) | Change | Before | After |
|---|---|---|---|
| frontend/src/features/people/components/people-directory.tsx:76 | SHORTENED | `description={`Everyone at Aceva. Basic details are visible to all staff; personal and pay details follow the hierarchy.${canAdd ? "" : " The Director (HR duty) adds and offboards employees."}`}` | `description={`Personal and pay details are limited by reporting line.${canAdd ? "" : " Only the Director adds or offboards people."}`}` |
| frontend/src/features/people/components/onboarding-wizard.tsx:63 | SHORTENED | `description="The system creates the Emp-ID and emails a welcome message with a link to set a password."` | `description="A welcome email with a password link is sent."` |
| frontend/src/features/people/components/onboarding-wizard.tsx:243 | REMOVED | `<p className="text-[12.5px] text-muted-foreground sm:col-span-2">The Emp-ID is assigned on save, in order (for example ACV-0015). It never changes and is never reused.</p>` | — |
| frontend/src/features/people/components/onboarding-wizard.tsx:240 | SHORTENED | `hint="A company or personal email. A company address is suggested from the name; replace it if needed. The welcome email goes here."` | `hint="Company or personal email. The welcome email goes here."` |
| frontend/src/features/people/components/onboarding-wizard.tsx:321 | REMOVED | `<p className="rounded-lg bg-muted px-3 py-2 text-[12.5px] text-muted-foreground">On save: the Emp-ID is created, a welcome email with a link to set a password is sent, and the change is saved in the audit log.</p>` | — |
| frontend/src/features/people/components/accounts-screen.tsx:73 | SHORTENED | `? "Every employee has one login account. You create an account by adding the employee: the system makes the Emp-ID and emails a link with which the person sets their own password." : "Every employee's login account and where it stands. View only: the Director creates and manages the accounts."` | `? "Accounts are created by adding an employee. They set their password from the email." : "View only: the Director creates and manages the accounts."` |
| frontend/src/features/people/components/accounts-screen.tsx:89 | REMOVED | `accent="var(--zone-control)" hint="people still with the company" />` | `accent="var(--zone-control)" />` |
| frontend/src/features/people/components/accounts-screen.tsx:90 | REMOVED | `accent="var(--signal)" hint="have signed in" />` | `accent="var(--signal)" />` |
| frontend/src/features/people/components/accounts-screen.tsx:91 | REMOVED | `accent="var(--info)" hint="created, nobody has signed in yet" />` | `accent="var(--info)" />` |
| frontend/src/features/people/components/photo-crop-dialog.tsx:23 | REMOVED | `Drag the picture to place it and zoom to get closer. The circle is what others will see.` | `The circle is what others will see.` |
| frontend/src/features/people/components/profile-screen.tsx:207 | SHORTENED | `Some parts of this profile are hidden. Personal, pay and document details follow the hierarchy and confidentiality rules.` | `Some parts are hidden by the hierarchy and confidentiality rules.` |
| frontend/src/features/people/components/profile-sections.tsx:376 | REMOVED | `You can update your phone, address and emergency contact. Ask the Director (HR duty) to change your CNIC.` | `Ask the Director (HR duty) to change your CNIC.` |
| frontend/src/features/access/components/org-screen.tsx:35 | SHORTENED | `? "The company's reporting lines and who can do what. You can change levels and reporting lines; every change needs a reason and is logged." : "The company's reporting lines and who can do what. View only: the Director changes levels and reporting lines."` | `? "Every change needs a reason and is logged." : "View only: the Director changes levels and reporting lines."` |
| frontend/src/features/access/components/departments-panel.tsx:35 | REMOVED | `description={`Each department has a head. Headcount counts active staff and people on notice.` | `description={`Headcount counts active staff and people on notice.` |
| frontend/src/features/access/components/departments-panel.tsx:239 | REMOVED | `<DialogDescription>The head is chosen explicitly. Only the Director can change it.</DialogDescription>` | `<DialogDescription>Only the Director can change it.</DialogDescription>` |
| frontend/src/features/access/components/departments-panel.tsx:228 | REMOVED | `{ description: "Reporting lines are not affected. The change is in the audit log." }` | `{ description: "Reporting lines are not affected." }` |
| frontend/src/features/access/components/org-node-sheet.tsx:82 | REMOVED | `{ description: "Access updates in every module at once. The change is in the audit log." }` | `{ description: "Access updates in every module at once." }` |
| frontend/src/features/access/components/org-node-sheet.tsx:85 | REMOVED | `{ description: "Their permissions change on their next request. The change is in the audit log." }` | `{ description: "Their permissions change on their next request." }` |
| frontend/src/features/access/components/org-node-sheet.tsx:94 | SHORTENED | `description: "The duty adds permissions on top of their role. A reason is required and saved in the audit log."` | `description: "The duty adds permissions on top of their role. Saved in the audit log."` |
| frontend/src/features/access/components/org-node-sheet.tsx:213 | REMOVED | `hint={`${REPORTS_TO_HINT[e.level]} The server checks the rules.`}` | `hint={REPORTS_TO_HINT[e.level]}` |
| frontend/src/features/access/components/org-node-sheet.tsx:233 | REMOVED | `hint="You can't give a level at or above your own. The server checks the reporting lines stay valid."` | `hint="You can't give a level at or above your own."` |
| frontend/src/features/access/components/stand-ins-panel.tsx:46 | SHORTENED | `? "No stand-ins set. View only: managers set their own stand-ins." : fallback ? `No stand-ins set. When you're away your approvals go to ${fallback.name} (${fallback.designation}).` : "No stand-ins set.";` | `? undefined : fallback ? `When you're away your approvals go to ${fallback.name} (${fallback.designation}).` : undefined;` |
| frontend/src/features/access/components/stand-ins-panel.tsx:55 | SHORTENED | `When a manager is away, their approvals go to a named stand-in for set dates. A stand-in is a manager who can approve, at the same level or higher (never the CEO / Founder / Owner). Without a stand-in, approvals go one level up the reporting line, but never on to the CEO / Founder / Owner: he approves only the Director&apos;s own requests.` | `An away manager&apos;s approvals go to their stand-in, or one level up if none is set. The CEO / Founder / Owner approves only the Director&apos;s own requests.` |
| frontend/src/features/auth/components/login-form.tsx:63 | REMOVED | `<AuthHeading title="Sign in" description="Use your Emp-ID and password." />` | `<AuthHeading title="Sign in" />` |
| frontend/src/features/auth/components/account-screen.tsx:43 | REMOVED | `title="My account" description={twoStepOff ? "Your profile, password and where you're signed in." : "Your profile, password, two-step login and where you're signed in."} seal="own" />` | `title="My account" seal="own" />` |
| frontend/src/features/auth/components/account-screen.tsx:91 | SHORTENED | `["Emp-ID", <span key="id" className="text-muted-foreground">Never changes and is never reused.</span>],` | `["Emp-ID", <span key="id" className="font-mono">{e.empId}</span>],` |
| frontend/src/features/auth/components/account-screen.tsx:39 | code (follows a removal) | `const [tab, setTab] = useUrlState<Tab>("tab", "overview"); const twoStepOff = useTwoStepOff();` | `const [tab, setTab] = useUrlState<Tab>("tab", "overview");` |
| frontend/src/features/auth/components/account-screen.tsx:? | REMOVED | `["Emp-ID", <span key="id" className="font-mono">{e.empId}</span>],` | — |
| frontend/src/features/access/components/roles-matrix.tsx:64 | SHORTENED | `"You can change the CTO, Sales, Finance and Development roles and the finance duty. The CEO / Founder / Owner role (view only, approves nothing), your own role and your own duties are fixed."` | `"The CEO / Founder / Owner role and your own role and duties can't be changed."` |
| frontend/src/features/access/api.ts:50 | REMOVED | ``${what} isn't part of Module 1 yet, so it is switched off while the real server is connected.`` | ``${what} is switched off while the real server is connected.`` |

## Notes for the owner

- My account, Overview: the "Emp-ID · Never changes and is never reused." row is removed. The plan removes that sentence, and the Emp-ID itself is already shown under your name on the same card, so the row would only repeat it. Its label "Emp-ID" goes with it.
- People heading: the plan's text, plus "Only the Director adds or offboards people." for those who can't add (why you can't; kept).
- access/api.ts: the demo-off error said "isn't part of Module 1 yet"; the build-plan reference is gone, the error stays.

## Kept (when in doubt, kept)

- Hires waiting for approval: "You authorize the level and reporting line…" / "The Director authorizes the level and reporting line…"; Add employee done screen "The Director must authorize the level and reporting line…" (browser test m3-live:125).
- "Pay details are added by the Director." and "You can finish onboarding now. The Director will see "Pay details missing"…" (m3-live:121).
- Offboard pop-up and its effects list, "Saved in the profile history.", reset-authenticator pop-up text (security), "Saved in the audit log."
- Accounts card hint "cannot sign in until unlocked" (an effect); welcome-email messages ("The old link no longer works."); "This view is logged."; "Visible to …" on every profile section.
- Profile: "The old values are kept in History.", "Every change keeps the old value in History, with your reason.", pay messages, "Stored in private file storage.", archive "The file is kept, never deleted.", level/reporting-line hints, "Weekly capacity: N hours.", all empty screens.
- Org: "View only. The Director changes levels and reporting lines." (m1-live:69), "Nobody changes their own level or reporting line.", "You can only change people below you in the reporting line.", "Only the Director can do this. A reason is required.", "Only the Director gives or ends duties. Each change is logged with its reason.", reason hints.
- Departments: "Office networks are used for optional office-only check-in (Settings).", "The change is saved in the audit log with your reason.", "A manager: the Director or the CTO."
- Roles: "Changing a permission changes access in every module at once. A reason is required and saved in the audit log.", "View only. The Director changes roles and permissions."
- Stand-ins: "View only. Managers set their own stand-ins.", "Their approvals go to the stand-in for these dates only.", stand-in hint "A manager who can approve, at your level or higher. Leave empty and your approvals go one level up." (a rule, 98 characters), end-early pop-up.
- Sign-in: "Printed on your welcome email, for example ACV-0007.", "Caps Lock is on.", password-reset texts (link works once, 15 minutes), "What the system records" and its line, two-step texts, "Required for the CEO / Founder / Owner, the Director and the CTO, and for Finance.", demo-accounts note (demo only).
- My account: "Phone, address, emergency contact, documents and pay.", Session rules and "Applied to everyone to keep company data safe." (kept when in doubt), "Changing it signs you out on every other device.", "Lost your phone? Ask the Director or HR for help…", "Security events are logged." messages.

## Tests changed

None. No unit or browser test checks the changed sentences.

## Checks run

- `npx vitest run src/features/sales src/features/people src/features/access src/features/auth src/components/ui/hint-text.test.ts` (shared with slice 7): 7 files passed; 1 failed: `sales/approvals.test.ts` timed out at 30 s. It imports none of the changed files; rerun with `--testTimeout=180000` it passes in 28 s, so it is the busy machine, not this change.
- `npx tsc --noEmit -p tsconfig.json` (one run covering slices 6 and 7): exit 0.
- `npx eslint src/features/people/components src/features/access/components src/features/auth/components src/features/sales/components`: 0 errors, 3 warnings that were there before (react-hook-form `watch()` in profile-sections.tsx).
- Not run (by instruction): Playwright `m1-live`, `m3-live`. The sentences they check (m1-live:69, m3-live:121, 125, 382) are unchanged.

## Review fixes (30 Dec)

- stand-ins-panel.tsx:55: the short text implied approvals could go up to the CEO / Founder / Owner. Added that they approve only the Director's own requests (checked in `features/access/logic.ts` and backend `approvals.service.ts`: Level 1 is never a stand-in and approves only for direct reports).
