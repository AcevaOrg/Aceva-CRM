# Module 16: sales tool integrations (plan section 21)

Connects the sales team's tools so their daily work is counted without anyone copying numbers: Apollo (read only),
MillionVerifier (email checks) and the outreach mailboxes (read-only IMAP). Salesforce is not connected on purpose:
Module 15 already does its job. It stays on the screen as an advice card.

## What is built, requirement by requirement

| Plan requirement | How it works |
|---|---|
| The CTO or the Director pastes a key; it is encrypted at once and never shown again | AES-256-GCM with `DATA_ENCRYPTION_KEY` (kept outside the database). Only the last 4 characters of an API key come back. Nothing of a mailbox password comes back. The database refuses a key stored in clear. |
| Changing or removing a connection needs "confirm again" | Saving a key, removing it, turning a tool off, adding or removing a mailbox and changing its login need step-up. Pausing does not. |
| "Test connection" shows what the key can read | Apollo: health and users (the users are listed at once, so they can be linked before turning on). MillionVerifier: the credits left. Each mailbox: logs in and opens the folders read-only. A tool cannot be turned on before a successful test. |
| User linking; unmatched work waits and is not counted | Only active Sales staff can be linked. One Apollo seat per person. Waiting items are counted after the link. A closed link is never edited or deleted, and each item stays with the person who held the seat at that time. |
| Sync every 15 or 30 minutes, only what changed, never twice | A due connection is claimed in the database, so two servers never run the same sync. Each item's own tool id is unique. The same email seen by Apollo and by a mailbox counts once. |
| Retry after 1, 5 and 15 minutes, then alert the CTO; show how old the figures are | As written. A second alert follows after 60 minutes of failing (a setting). It keeps trying, and the next good sync fills the gap. The health screen and "My sales day" show the last update time. |
| Each item goes to the lead's timeline and to activity tracking | Matched to a lead by email address, only when the person may work on that lead (their own, or the sales manager for the team). It moves an open deal forward only (first email: Contacted; reply: Replied) and a new reply notifies the lead's owner. Module 4 records it with the tool's name. |
| Only work counts are read; no message text | The mailbox reader can ask only for From, To, Date, Subject and Message-ID, with read-only commands. Subjects are looked at and never stored. Apollo subjects and bodies are ignored. Before a raw answer is saved, only a short list of fields is kept (ids, states, times and email addresses). |
| Raw answers kept 30 days, then deleted | Deleted after 30 days; the other side's email address on each item is cleared at the same time. |
| New Apollo contacts become leads | A linked salesperson's new contact becomes their lead under Module 15's rules (no duplicate, never a do-not-contact email). |
| An unsubscribe goes on the do-not-contact list | An unsubscribe that Apollo reports is added (needs `SALES_DNC_HMAC_KEY`; without it the sync fails and retries, so the request is not lost). |
| Email checks through Aceva; 1 credit each; not again within 90 days | Leads, "Verify emails": a preview with the cost, then the check. A salesperson checks only leads they may change. The email address is the only thing sent out. Aceva keeps a keyed hash of each checked address, not the address. |
| Health screen | Status, last good sync, items today, Apollo calls against the limit, credits and days left, bounce rate per mailbox and domain (today and 7 days), unmatched users, recent runs, Sync now, Pause, Change key. |
| Alerts | Failing (CTO), credits below the level (sales managers and Director), bounce rate over 3% (sales managers), new unlinked Apollo user (CTO), Apollo key older than 90 days (CTO). A changed key or a connection turned off is a security event in Module 4 and notifies the CTO and the Director (not the person who did it). |
| A salesperson sees their synced activity and can flag a wrong count | "My sales day": synced activity and "This count is wrong". The sales manager keeps it or leaves it out, never on their own flag. The record is never changed. |
| When a salesperson leaves, the link closes and history stays | Automatic when Module 3 processes the leaver. The CTO is told the seat is free. |
| Counted in daily targets | "Emails sent" = what the tools counted (from a mailbox, only mail to one of Aceva's leads), plus hand-logged emails for leads no tool counted that day. "Emails checked" is measured from the day MillionVerifier is connected; before that it stays "Not measured yet". |

## Setup

1. **Database:** one new migration, `20261212090000_m16_integrations`. It only adds things (12 tables, 2 values on the
   sales activity type). Apply it with `npm run db:migrate`. **Check which database `backend/.env` points at first.**
2. **Keys already needed by the app:** `DATA_ENCRYPTION_KEY` and `SALES_DNC_HMAC_KEY`. No new environment variables.
3. **Website:** add `m16` to `NEXT_PUBLIC_LIVE_MODULES` together with `m15` and keep `NEXT_PUBLIC_ENABLE_PHASE2=true`.
4. **Scheduled syncs** run on the API server whenever background work is on (the default outside tests).
5. **Settings** (the Director, `PUT /settings/modules/integrations`): `creditsAlertBelow` (1000), `bounceLimitPct` (3),
   `failingAlertMinutes` (60), `recheckDays` (90).
6. **Real accounts:** Apollo needs a paid plan and a master API key. Use company accounts only, never personal ones.

## How to check by hand

Without real tool accounts you can check access, step-up and the safe failures (steps 1 to 4). Steps 5 to 10 need real
accounts.

1. Sign in as a salesperson (ACV-0009): there is no Integrations page. Sign in as the CEO / Owner (ACV-0001): the page
   opens, view only. Sign in as the CTO (ACV-0004): all three tools show "Not connected".
2. CTO: open Apollo, paste any made-up key. You are asked to confirm your password and code. Afterwards only the last 4
   characters show.
3. CTO: "Test connection" says Apollo did not accept the key, and the tool cannot be turned on.
4. Director (ACV-0003): a notification says the key was added.
5. CTO: paste the real key, test, link each Apollo user to a salesperson (a developer is not offered), choose 15 minutes
   and turn on. "Sync now": the run shows how many items arrived.
6. Salesperson: the lead you emailed through Apollo shows "Email sent (Apollo)" on its timeline, the deal is in
   Contacted, and "My sales day" counts it with the time of the last update.
7. CTO: add one outreach mailbox (address, IMAP server such as `imap.hostinger.com`, password), test it, turn the
   mailbox sync on. An email already counted from Apollo is not counted again (the run shows it as a duplicate).
8. Director: connect MillionVerifier. Salesperson: Leads, "Verify emails": check the cost in the preview, run it, and run
   it again (the second run spends no credit).
9. Salesperson: flag one synced item. Director: leave it out. The salesperson's count goes down.
10. CTO: replace the key with a wrong one. After about 21 minutes of retries the CTO is told, and the screens show when
    the figures were last updated.

## Check against real accounts before relying on it

All automated tests use saved sample answers and a pretend mail server. No real tool has been called.

- **Apollo phone calls and new contacts:** the public documentation does not fully describe the calls list. If the key
  or the endpoint refuses, emails still sync and the run says what could not be read.
- **Apollo reply and bounce fields:** how Apollo fills `replied`, `reply_class` and `bounce` is not documented. Compare
  one day's numbers with Apollo's own screen.
- **MillionVerifier:** the credits address and the wording of its error answers could not be confirmed from the public
  documentation. "Test connection" uses the credits address, so try it first.
- **Hostinger mailboxes:** confirm the sent folder is found. The test says so if it is not.

## Choices made while building (please confirm)

1. **Mailbox reader:** the plan names the ImapFlow library. A small read-only reader was written instead, because
   installing a package would have changed `node_modules` while another build was using it. It can only send read-only
   commands. ImapFlow can replace it later if you prefer.
2. **Reply time:** Apollo gives no reply time, so the time Aceva first saw the reply is used.
3. **How far back:** nothing from before the day a tool was first turned on is read. Each sync looks at the last 14 days
   for late replies and bounces.
4. **Same email from two tools:** same sending mailbox, same recipient and close in time (15 minutes for a send, 72
   hours for a reply or bounce). The first one received counts.
5. **Mailbox inbound mail:** counted as a reply when the subject starts with "Re:" (or its German or Nordic forms) or
   the sender is a lead. Automatic answers and no-reply senders are ignored.
6. **A wrong link:** items already counted do not move to another person. The salesperson flags them and the manager
   leaves them out.
7. **Apollo tasks** are not counted: the plan's activity list has no kind for them.
8. **Mailbox mail and targets:** anyone with a mailbox can send mail to any address, so a mailbox email counts toward
   "emails sent" only when it went to one of Aceva's leads (or Apollo reported the same email). Apollo is the company's
   own account, so its emails all count. A lead added after the email was sent does not make it count.
9. **Someone else's lead:** an item about a lead the person may not work on counts for them but does not touch that
   lead.
10. **Bounces and dates:** only the mail system's own failure notice counts as a bounce. An item dated in the future
    is ignored.

## Known limits and open points

- Dialer calls usually carry no lead email, so they count for the person but may not appear on a lead's timeline.
- **Mailbox figures can still be faked in two ways.** Sender checks (SPF, DKIM) are not made, so someone outside who
  fakes a lead's address can make a reply appear. A person with a mailbox password can put made-up mail to their own
  leads into its folders: trust it as much as a hand-logged entry, and compare with Apollo when in doubt.
- An imported Apollo contact becomes the lead of whoever Apollo names as its owner. The audit log shows the sync made
  it, and on whose behalf.
- The Module 6 sales scorecard still uses the stand-in sales source (it was not connected to Module 15), so bounce rate
  does not reach a scorecard yet.
- Modules 10 to 12 are being merged separately. Module 12's settings include three thresholds meant for this module
  (sync failing minutes, credits level, bounce rate). After that merge, keep one place for them. This module uses the
  `integrations` module settings.
- Not done: browser (Playwright) tests for these screens, and a click-through in a real browser.

## Option B: more than one Apollo account (December 2026)

Some sales teams have their own Apollo account. Each one is a separate connection with its own key, users, links, sync,
usage, items, runs and alerts. The plan is in `Implementation plan multiple Apollo accounts in Aceva CRM (Option B).pdf`.
MillionVerifier stays one company-wide connection.

| Rule | How it works |
|---|---|
| Names | The first account keeps the name `apollo`. An added one is `apollo-<label>`, where the label is 2 to 20 lowercase letters, digits and single hyphens (no hyphen at the start or end, no double hyphen). One rule (`isApolloTool` in `@aceva/contracts`) is used by the API, the screens and the tests, and the database checks the same rule. Each account also has a team name ("Team Sara") shown on its card and in alerts. |
| Who adds and removes | The CTO and the Director (`integrations.manage`), with "confirm again" (step-up). The CEO / Owner sees every account and changes nothing. No new permission was added. |
| Adding | Integrations, "Add Apollo account": the label and the team name. It starts with no key and turned off, and nothing is read until its key is saved, tested and turned on (the same steps as the first account). At most 20 Apollo accounts. A name already used, including a removed account's name, is refused. |
| Keys | Each key is encrypted on its own (AES-256-GCM) and only its last 4 characters come back. Each key has its own age: the 3-monthly reminder names the team ("The Apollo (Team Sara) master key is due to be changed"). |
| Users and links | Each account lists its own Apollo users, even when two accounts use the same Apollo user id. Only active Sales staff can be linked. One Apollo seat per person across every Apollo account: linking someone who already holds a seat in another account is refused (`409 already_linked`, naming that account). |
| Sync | Each account is synced, retried and alerted on its own. A wrong key or an Apollo outage in one account does not stop the others or mark them as failing. |
| Counted once | The same email seen through two Apollo accounts, or through an account and a mailbox, counts once (the first one received). A contact from any account becomes the lead of the linked salesperson who owns it in Apollo; an email address someone already has as a lead is skipped, and ownership never moves. |
| Sales screens | Salespeople see one Apollo status: on when any account is on, failing when any account that is on is failing, and the oldest last update of them. |
| Removing | Only an added account can be removed (the first one is disconnected as before). Its key is erased, it is turned off, its open user links are closed, its alerts are resolved and it disappears from every list. Synced items, runs, closed links and the audit log are kept, so counted work does not change. Its name is never used again. |

### MillionVerifier results

Results are kept as MillionVerifier gives them: valid, invalid, **disposable** (new; it used to be saved as invalid),
catch-all and unknown. MillionVerifier itself calls catch-all and unknown "risky", not bad, and does not charge for
them. Aceva never deletes, rejects or moves a lead because of a check. The single-email check through Aceva stays as
it was: one credit each, up to 100 leads per run, never again within 90 days, and never repeated automatically.

### Setup and rollback

1. **Database:** one new migration, `20261216090000_m16_apollo_accounts`. It widens the tool-name checks to allow
   `apollo-<label>`, adds `display_name`, `removed_at` and `removed_by` to `integration_connections`, and adds the
   `disposable` value to `sales_email_check`. The existing `apollo` row and all its data are unchanged. Apply it with
   `npm run db:migrate` **only after checking which database `backend/.env` points at**, and back the database up first.
2. Nothing else: no new environment variables, packages or permissions.
3. **Rolling the code back:** the previous code only reads the fixed rows (`apollo`, `millionverifier`, `mailboxes`)
   and ignores added accounts, so their history stays in place. One thing to know first: the previous screens do not
   know the `disposable` result. Before rolling back, either keep the new code or run, by hand and after a backup,
   `UPDATE sales_leads SET email_check = 'invalid' WHERE email_check = 'disposable'` (that was the previous meaning).
   PostgreSQL cannot remove an enum value, so the migration itself is not reversed.

### How to check by hand (Option B)

1. CEO / Owner (ACV-0001): Integrations has no "Add Apollo account" button. Salesperson (ACV-0009): no Integrations page.
2. CTO (ACV-0004): "Add Apollo account", label `sara-` is refused (ends with a hyphen), `sara` with team "Team Sara" asks to
   confirm again and opens the new account at its key step. The card "Apollo.io (Team Sara)" shows "Not connected".
3. Adding `sara` again is refused.
4. Save a made-up key on the new account: the test fails for that account only; the first Apollo card is unchanged.
5. With real accounts: connect both, link a salesperson in one account and try to link the same person in the other
   (refused). Sync both and compare the counts with each Apollo account's own screen.
6. CTO: open the added account, "Remove account", confirm again. It disappears, the first account is unchanged, and
   adding `sara` again is refused.

### Not done in this change

- Manual Apollo prospect search, enrichment and "approve and import" (plan section 6): left for a separate change, as
  agreed.
- Renaming a team is possible through the API (`PATCH /integrations/:tool {displayName}`) but has no screen yet.
- No real Apollo or MillionVerifier account was used. All tests use saved sample answers.

## Verification

As of 27 November 2026, after the security review fixes, on the local test database only:

- Type check: contracts, backend and frontend, 0 errors. Lint: the new and changed backend and frontend files are
  clean.
- Contracts tests 85/85. Frontend unit tests 31/31. Backend tests without a database 687/687.
- Database tests, **18 files, 324/324 passed**: Module 16 (28), Module 15, Module 4, the shared notifications and
  event delivery, the database rules and Module 3 leaving. The database tests of the other modules were not run.
- **Security review** (a separate read-only pass): no key, password or message text found leaking; permissions,
  step-up, the mail-server address checks and the flag rules found sound. It reported 3 medium and 4 low problems, and
  all 7 were fixed, and tests were added for the fixes. In short: forged or future-dated mail can no longer touch leads;
  mail to non-leads no longer counts toward targets; a hostile mail server or tool is cut off by size and time limits;
  two servers cannot pay for the same email check; oversized tool ids are skipped; leads made by the sync are audited
  as such; and raw answers keep only listed fields. The fixes were not reviewed a second time.
