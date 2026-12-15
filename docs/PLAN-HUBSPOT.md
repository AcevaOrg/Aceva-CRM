# Plan: HubSpot connection (Module 16, sales tool integrations)

Status: DRAFT, waiting for the owner's OK (written 2026-12-14). Not started. `docs/PLAN.md` is a different, finished plan and is not changed by this work.

---

## 1. Goal

Add HubSpot as a real, read-only sales-tool connection in Module 16, built the same way as Apollo. Every 15 or 30 minutes Aceva reads from one HubSpot account: emails (sent, replies, bounces), calls, meetings, new contacts and deals. Each HubSpot owner is linked to one salesperson's Emp-ID. HubSpot emails and the leads it brings in count toward the sales team's daily targets, and each email counts once even when Apollo or an outreach mailbox saw it too. Aceva never writes to HubSpot. Nothing else in the system behaves differently.

## 2. Assumptions

1. **One HubSpot account (one portal)**, held in one connection named `hubspot`. If several are needed later, the Apollo pattern (`hubspot-<label>`) can be added. Nothing in this plan blocks that.
2. **Auth is a HubSpot Service Key** (Settings > Integrations > Service Keys) sent as `Authorization: Bearer <key>`. Legacy private apps can no longer be created (since 2026-10-26). OAuth / a public app is out of scope.
3. **The REST API is called with plain `fetch`** through the existing `askTool` helper (`backend/src/integrations/connectors/tool-http.ts`: no redirects, 30 s timeout, 5 MB cap). The HubSpot SDK is not used. Base path `/crm/v3/...`, kept in one constant. The dated versions (`/crm/objects/2026-03/...`, and `2026-09`, which looks like a beta) can be switched to later by changing that constant.
4. **No webhooks.** Data comes by polling, through the existing scheduler (`SyncService.tick`, claim and lock, retries after 1, 5 and 15 minutes, alerts).
5. **Only the CTO and the Director manage the connection** (project memory). They save the key, test it, link users and turn it on or off, with step-up ("confirm again"), exactly like Apollo.
6. **The daily targets that HubSpot can move** are `emailsSent` (through `integration_items`) and `leadsAdded` (an imported contact becomes a lead whose `created_by` is the salesperson, the same as Apollo). The daily targets have no calls or meetings metric. HubSpot calls show on the sales dashboard and in synced activity through the existing `countContacts(..., 'call')`.
7. **Our own Pipeline (Module 15, `backend/src/sales/deals.service.ts`) stays the system of record for deals.** HubSpot deals are never written into `sales_deals`.
8. **Company days run 2:00 AM to 2:00 AM Pakistan time** everywhere (`companyDay` / `companyDayRange` in `backend/src/common/pakistan-time.ts`).
9. **Tests run only against the local test database `aceva_m15_test`.** Development uses local `aceva_dev`. Nothing is ever run against Supabase. No test calls the real HubSpot: the tests use a fake HubSpot behind `TOOL_FETCH`, like `FakeTools` in `backend/test/helpers/sales-tools.ts`.

## 3. Open questions (each has a recommended answer; I need a yes or a change)

| # | Question | Recommended answer | Why |
|---|---|---|---|
| Q1 | **HubSpot deals: show them, or import them into our Pipeline?** | **Show them read-only.** Each salesperson sees their own HubSpot deals (name, stage label, pipeline, amount + currency code, close date, last changed), and the sales manager sees the team's. They are kept in their own table and never create, move or close a deal in `sales_deals`. | Our Pipeline has rules HubSpot does not follow: forward-only stage moves, Won needs confirmation (`wonStatus`), commission (M15.7) is built on our deals, and money is PKR/USD only and never converted. Importing would create duplicate deals, skip the Won check and feed commission from outside data. |
| Q2 | **Does a HubSpot deal marked "won" count toward the monthly won-value target?** | **No.** It is shown as "Won in HubSpot" for information only. | The won target counts only `sales_deals` with `wonStatus = confirmed`, per currency (`SalesMetricsService.monthValues`). HubSpot amounts can be in any currency, and a HubSpot stage can be moved back at any time. Counting them would bypass the Won confirmation and break the currency rule. If the deal is real, the salesperson records it in our Pipeline. |
| Q3 | **Lead source for imported HubSpot contacts** | **Add a new lead source `hubspot`** (additive enum value, plus a label on the screens). It is not offered in the manual "Add lead" form. | Using `apollo` would be wrong data. Without a source of its own, the "leads by source" report cannot show what HubSpot brought in. |
| Q4 | **HubSpot replies and calls on a lead's timeline: should they move our deal forward (call/email → Contacted, reply → Replied + notify the owner), as Apollo's do today?** | **Yes, the same as Apollo.** This is Module 15's existing rule for every tool contact (`ActivitiesService.recordFromTool`). It only moves a deal forward, never Won or Lost. | "Like Apollo". It is the activity moving the deal, not HubSpot's deal data. If you say no, HubSpot items still count but are kept off lead timelines. |
| Q5 | **HubSpot meetings: should they count toward the monthly "meetings booked" target?** | **Not in v1.** Meetings are stored and shown in synced activity, but they do not go on the lead timeline and do not count toward meetings booked. | Meetings booked is a monthly target fed by meeting activities typed in by hand. Adding HubSpot meetings would double-count with those, and the owner asked for daily-target counting only. A later Could slice can add it with a "same lead, same day" dedupe. |
| Q6 | **Manually logged HubSpot activity.** In HubSpot a user can type in ("log") an email, call or meeting and back-date it. Should that count? | **Count it, with two guards:** (a) an activity whose HubSpot creation time (`hs_createdate`) is more than 48 hours after its activity time (`hs_timestamp`) is recorded but not counted (marked excluded, reason "back-dated in HubSpot"); (b) anything dated in the future is already dropped by ingest. The salesperson can still flag a wrong count. | This stops anyone filling an old day afterwards. Whether HubSpot marks "logged by hand" versus "tracked/sent" (for example `hs_email_logged_from`) is **unverified**. The spike (slice 0) checks it, and if such a property exists we can count only tracked activity instead. |
| Q7 | **Which calls count?** | **Outbound calls with a final status** (`COMPLETED`, `BUSY`, `NO_ANSWER`, `FAILED`). Not `CANCELED`, and not ones still running (`QUEUED`, `RINGING`, `IN_PROGRESS`, `CONNECTING`): those are picked up by a later sync once they finish. Inbound calls are not counted. | Apollo counts every dialer call (attempts too). The label is "Call made". |
| Q8 | **HubSpot opt-outs and the do-not-contact list** | **v1: do not import a contact that is opted out of email in HubSpot** (property `hs_email_optout`, unverified), and do not write to the DNC list. Should slice S2 can add HubSpot opt-outs to the DNC list (a new DNC source `hubspot`). | Read-only and smallest scope. It still never turns an opted-out person into a lead. |
| Q9 | **Owner → Emp-ID suggestion by email** | **Yes.** On the HubSpot users list the server proposes the active salesperson whose work email equals the owner's email. **The CTO or Director must still click to link.** Nothing is linked automatically. Only HubSpot gets the suggestion, so the Apollo screens stay as they are. | Saves typing and keeps a human check (the brief's rule). |
| Q10 | **A real HubSpot account for the spike** | You provide a HubSpot account (or a free developer test account) in which you can create a Service Key, with a little test data: 2 users, a few emails, calls, meetings, contacts and deals, ideally including some emails logged by the Apollo→HubSpot sync. | Scope names, and whether a Service Key can read emails without a write scope, are not verified (see Risk R1). |
| Q11 | **Who sees HubSpot deal names and amounts?** | Each salesperson sees their own deals, the sales manager sees their team's, and the CEO/Owner, Director and CTO see all of them. These are the same access rules as synced activity (`SalesAccessService`). | Deal amounts are sensitive. |

**Decisions (owner, 14 December 2026):** all recommended answers Q1 to Q11 are accepted. For Q10 the owner creates a free
HubSpot developer test account with sample data and a read-only Service Key, and puts the key in `backend/.env` as
`HUBSPOT_SPIKE_KEY` (never in chat, never committed). The spike only reads.

## 4. Feasibility verdict

**FEASIBLE WITH CHANGES**

It can be built with the current stack and the existing Module 16 pipeline (connection, claim/lock, retries, alerts, tool users and links, `integration_items`, `duplicate_of_id`, counting SQL). Three changes are needed:

1. **A spike against a real HubSpot account comes first (slice 0).** Scope names and read-only feasibility are unverified, and one community report says reading emails with a Service Key needed a contacts *write* scope. If read-only scopes really are impossible, Aceva still never writes (the client only sends GET and `.../search` POST), but the key would hold more power than needed. That has to be your decision.
2. **Deals are shown, not imported, and they do not count toward the won target** (Q1, Q2).
3. **Meetings are recorded but do not count in v1** (Q5).

No paid service is needed beyond the HubSpot plan you already have. Which HubSpot tiers allow Service Keys, and with which scopes, is unverified. The spike answers that.

## 5. Risks and mitigations

| # | Risk | Effect | Mitigation |
|---|---|---|---|
| R1 | **Service Key scopes are unverified.** The likely set is `crm.objects.owners.read`, `crm.objects.contacts.read`, `crm.objects.deals.read`, `sales-email-read`, `crm.objects.calls.read`, `crm.objects.meetings.read`. Calls/meetings scopes may not be available to Service Keys, and emails may need more than `sales-email-read`. | No connection, or a key with too much power. | Slice 0 spike with a real key, recording what each endpoint returns. Only **owners + emails** are required. Calls, meetings, contacts and deals are optional, like Apollo's calls and contacts: if one cannot be read, the sync still runs and the run note says "Calls could not be read with this key". "Test connection" shows exactly what the key can read, and on a 403 it names the missing scope. |
| R2 | **Double counting with Apollo.** Apollo's HubSpot integration logs sequence emails and dialer calls into HubSpot, so the same email or call arrives twice. | Inflated targets. | HubSpot joins the existing "same email" group (Apollo accounts + mailboxes): same kind + same sending mailbox + same other side + within 15 min (sent) / 72 h (reply, bounce), via `pickSameEmail` and `duplicate_of_id`. New call rule, used only when one side is HubSpot: same other side's email + within 2 minutes. The spike checks how far apart the timestamps are when Apollo copies an email into HubSpot. If they are more than 15 minutes apart, that gap gets its own window for Apollo↔HubSpot pairs. Each run already reports a `duplicates` count, and the flag/exclude path stays available. |
| R3 | **Search API limits:** 5 requests/s per account, at most 200 per page, a 10,000-result cap per query, and no rate headers on search. | A sync stops partway or gets 429s. | Read **incrementally**: `hs_lastmodifieddate >= lastSuccessAt - 60 min` (the first run starts at the connection's `syncFrom` day). A failed run leaves `lastSuccessAt` where it was, so the next run covers the gap. Sort `hs_lastmodifieddate ASC`. When a query nears 9,800 results, start it again from the last value seen (GTE) and dedupe by id. If a restart does not move the cursor forward, stop with a note instead of looping. Searches are spaced at least 250 ms apart per run. A 429 is retried in the run after 1, 2 and 4 s; after that it is `ToolError('rate_limited')` and the normal retries at 1/5/15 min take over. Daily usage is shown from `X-HubSpot-RateLimit-Daily` / `-Daily-Remaining` on non-search answers, when present. |
| R4 | **Search results carry no associations**, so calls and meetings arrive without the contact's email. | No lead match and no call dedupe. | For the calls and meetings in one run: v4 batch associations (call→contact), then batch-read the contacts' `email` (100 per request). Emails do not need this: `hs_email_to_email` / `hs_email_from_email` are on the record. A call with no associated contact is counted but cannot be deduped or matched to a lead (this is written down and tested). |
| R5 | **HubSpot records can be edited** (time, owner) and deleted. | The count drifts. | Same rule as every tool: the first version Aceva saw is the record (the `keep_integration_item` trigger). Later edits are ignored, and an item deleted in HubSpot stays counted. Back-dating guard (Q6). The salesperson flags it and the manager excludes it. |
| R6 | **Counting rule change in shared SQL.** In `countContacts`, a mailbox email to a non-lead counts only if an Apollo record of it exists. HubSpot must vouch the same way. | If this is missed, an email seen by a mailbox (first) and HubSpot (second) is not counted at all. | One additional `OR d.tool = 'hubspot'` in that clause. It only has an effect when a HubSpot item exists. A regression test covers it both ways. |
| R7 | **"Do not change other behaviour" while touching shared code** (`ingest.service.ts`, `tool-names.ts`, `item-rules.ts`, `connections.service.ts`, `sales-metrics.service.ts`, the migration's `integration_tool_ok`). | A regression in Apollo/mailbox counting. | Rule: **with no HubSpot data present, every existing path gives the same result.** `backend/test/m16-integrations.test.ts` and `m16-apollo-accounts.test.ts` must pass. The only planned edits to existing tests are exact lists that gain `hubspot` (listed in slice 1). No assertion is removed or loosened. Each shared-code change gets a pure unit test showing that Apollo/mailbox-only input is unchanged. |
| R8 | **Migration safety:** CHECK constraints name the allowed tools and item kinds; `integration_tool_ok` must stay schema-qualified so restores keep working (migration `20261218150000_restore_safe_tool_rule`); enum `ADD VALUE`; the CRLF/checksum problem from project memory. | A failed deploy or restore. | One forward-only, additive migration (slice 1): `CREATE OR REPLACE` the tool functions with `public.` names, re-create the inline tool-user CHECK, add `meeting` to the item kinds, `hubspot` to the activity source CHECK and the `sales_lead_source` enum, the new deals snapshot table, and a seed `hubspot` row. No row is rewritten. Saved with LF line endings, checksum checked before applying, applied to `aceva_dev` / `aceva_m15_test` only, and tested with a `pg_dump` / `pg_restore` round-trip on the test database. |
| R9 | **Personal data:** HubSpot emails have subjects and bodies; deals have names and amounts. | A privacy leak. | Only the listed properties are requested. Subject, body, `hs_email_html`/`text` and `hs_email_headers` are never asked for. Raw answers go through `redactRaw` (every text field removed) and are kept 30 days. `contactEmail` is cleared after 30 days by the existing housekeeping. Deal names are shown only under Q11's rules. |
| R10 | **The key leaks.** | Full read of the CRM. | Same as Apollo: AES-256-GCM through `CryptoService`, only the last 4 characters ever shown, step-up to save/remove/turn off, a security notice to the CTO and Director, audit entries, a 90-day rotation alert (extended to `hubspot`), and the key is never logged or put in an error message (`safeMessage`). Security audit in slice 8. |

## 6. Scope

### Must (the minimum that meets the goal)
- M1. A `hubspot` connection: save key (step-up), test connection (lists what the key can read), turn on/pause/off, sync every 15/30 minutes, sync now, retries 1/5/15, alerts (sync failed, failing > N min, unlinked user, key rotation 90 days).
- M2. HubSpot owners become tool users. The CTO/Director links each to an Emp-ID (Sales staff only, one HubSpot seat per person), with a suggestion by email. Offboarding closes the link (existing handler). Waiting items go to the person once linked.
- M3. Emails (sent / reply / bounce) and outbound calls become `integration_items`. They count toward `emailsSent` and the dashboard once only (deduped against Apollo and mailboxes), go on the lead's timeline when they match a workable lead, and into activity tracking (Module 4) with source `hubspot`.
- M4. Meetings become items of the new kind `meeting` (recorded and shown, not counted: Q5).
- M5. New HubSpot contacts owned by a linked salesperson become that person's leads (source `hubspot`), under Module 15's rules: one owner, no duplicate, never a DNC email, and never an opted-out contact (Q8). They count toward `leadsAdded`.
- M6. HubSpot deals are shown read-only per salesperson (Q1), with stage labels from the pipelines API. They never touch `sales_deals` and do not count toward the won target (Q2).
- M7. Screens: a HubSpot card on the health screen, the connect wizard (about, key, test, users, schedule), a users list with suggestions, HubSpot freshness in synced activity / tool status, and a "HubSpot deals" panel.
- M8. Security review passes (slice 8).

### Should
- S1. Message-ID matching: if the spike shows that `hs_email_headers` carries a Message-ID, add a hashed Message-ID column so the HubSpot↔mailbox match no longer depends on the time window.
- S2. HubSpot email opt-outs go on the do-not-contact list (new DNC source `hubspot`).
- S3. A link from each HubSpot deal row to HubSpot (`https://app.hubspot.com/contacts/<portalId>/deal/<id>`).

### Could
- C1. HubSpot meetings count toward "meetings booked", deduped against a manual meeting for the same lead on the same company day.
- C2. More than one HubSpot account (`hubspot-<label>`, the Apollo Option B pattern).
- C3. Move to the dated API versions once they are out of beta.

### Not doing
Writing anything to HubSpot; webhooks; importing deals into our Pipeline; email open/click tracking (HubSpot exposes no such property on the email object); storing subjects or bodies; Salesforce (stays an advice card).

## 7. Acceptance criteria (Must)

All backend tests run against `aceva_m15_test` with the fake HubSpot. "Tool items" means rows in `integration_items` with `tool = 'hubspot'`.

**AC1 Connection (M1)**
1. Given the CTO with step-up, when they POST `/integrations/hubspot/key`, then 200, the view shows `keyLast4` only, `secret_enc` matches the encrypted format, an audit `integrations.key.saved` row exists, and a security notice is sent. A Level-4 salesperson and the Owner get 403.
2. Given a saved key, when POST `/integrations/hubspot/test` runs and the fake answers owners + emails with 200 and calls with 403 naming `crm.objects.calls.read`, then `ok: true`, `canRead` lists owners and emails, and the answer says calls are not readable and names the scope. When owners answer 401, `ok: false` with "HubSpot did not accept the key", and the key does not appear anywhere in the answer, the logs or the raw rows.
3. PATCH `{status:'on'}` before a successful test → 409 `test_first`. After the test → `enabled`, and `syncFrom` = today's company day.
4. A sync whose fake returns 500 three times in a row is retried at 1, 5 and 15 minutes (`nextSyncAt` checked with the test clock), then raises a `sync_failed` alert for the CTO and carries on at the normal interval.
5. A 429 inside a run is retried after 1, 2 and 4 s (fake clock) before the run fails as `rate_limited`.
6. Every request the client sends is GET, or a POST to a path ending in `/search` or `/batch/read` (asserted on the fake's request log for a full sync). It never sends PUT, PATCH, DELETE, or a POST to any other path.
7. With `keySetAt` 90 days ago, `evaluate()` raises a `key_rotation` alert for `hubspot`. Saving a new key resolves it.

**AC2 Owners and linking (M2)**
1. A sync stores each active owner as a tool user (`externalUserId` = owner `id`, not `userId`). An archived owner, or one no longer listed, gets `goneAt`. A new unlinked owner raises one `unlinked_user` alert.
2. GET `/integrations/hubspot/users` returns `suggestedEmpId` for an owner whose email equals an active salesperson's work email (case-insensitive), and null otherwise. No link exists until PUT `/integrations/hubspot/users/:id` is called.
3. Linking to a non-Sales employee → 400 `not_sales`. Linking a person who already holds a HubSpot seat → 409 `already_linked`. Linking a person who holds an Apollo seat is allowed (different tools).
4. Items that arrived while the owner was unlinked are assigned on link, and the person's `emailsSent` rises by exactly that number.
5. `employee.offboarded` closes the HubSpot link with `employee_left`, and the person's history stays.

**AC3 Emails and calls count once (M3)**
1. Given a linked owner and 3 HubSpot emails (direction `EMAIL`, status `SENT`) today, `dailyValues(...).emailsSent` = 3. A second sync with the same answers adds 0 items.
2. Status `BOUNCED` → one `email_sent` + one `bounce` item, both at the send time. `INCOMING_EMAIL` → one `reply` item (mailbox = the to-address, other side = the from-address). `FORWARDED_EMAIL`, `SCHEDULED`, `SENDING`, `FAILED` → no item.
3. **Dedupe with the mailbox:** an outreach mailbox already saw the email (same mailbox address, same recipient, 4 minutes apart). The HubSpot item is stored with `duplicate_of_id` set, the run reports `duplicates: 1`, and `emailsSent` rises by 1, not 2. The same holds in the reverse order (HubSpot first, mailbox second).
4. **Dedupe with Apollo:** the same email reported by Apollo and HubSpot counts once, in both orders.
5. **Vouching:** a mailbox email to a non-lead that HubSpot also reported counts once (R6). A mailbox email to a non-lead that nobody else reported still counts 0 (unchanged).
6. **Calls:** an outbound `COMPLETED` call associated to a contact counts once in `countContacts(..., 'call')`. An Apollo call to the same email 1 minute apart makes it a duplicate (both orders). `CANCELED` / `IN_PROGRESS` / inbound calls → no item.
7. An item matched to a lead the person owns goes on the lead's timeline with source `hubspot`, the summary "Email sent (HubSpot)", and moves an open deal forward only (Q4). A lead owned by someone outside the person's team gets no timeline entry, but the item still counts for the person.
8. Back-dating guard (Q6): an email with `hs_createdate` 3 days after `hs_timestamp` is stored with `excluded_at` set and is not counted.
9. Items before the connection's `syncFrom` company day are never stored. An activity at 01:30 Pakistan time counts on the previous company day.
10. **No change without HubSpot:** `backend/test/m16-integrations.test.ts` and `m16-apollo-accounts.test.ts` pass, with only the list edits named in slice 1.

**AC4 Meetings (M4)**
1. A HubSpot meeting of a linked owner becomes an item with kind `meeting` (time = `hs_meeting_start_time`, falling back to `hs_timestamp`) and appears in GET `/sales/tool-activity` with `counts.meeting = 1`.
2. It creates no `sales_activities` row, and `monthValues(...).meetingsBooked` and the dashboard meetings figure do not change.

**AC5 Contacts → leads (M5)**
1. A contact created today, owned by a linked salesperson, with an email and a name → one lead with `source = 'hubspot'`, owner and `created_by` = that person, and an audit `integrations.lead.imported` row. `leadsAdded` +1.
2. An email that is already a lead (anyone's) → no new lead and no ownership change. A DNC email → no lead. `hs_email_optout = true` → no lead. An owner that is unlinked or not in Sales → no lead (the contact is looked at again while inside the 14-day window).
3. The same person imported from Apollo first → the HubSpot import is skipped (first import wins).
4. A sync run twice → still one lead.

**AC6 Deals read-only (M6)**
1. A sync stores the linked owners' open deals, plus deals closed on or after `syncFrom`, in `integration_hubspot_deals`, with the stage label and pipeline label from `/crm/v3/pipelines/deals`. A later sync updates a deal's stage in place.
2. GET `/sales/hubspot-deals` returns the caller's deals. The sales manager can pass `empId` for someone in their team. A salesperson asking for someone else → 403.
3. After a sync with 2 HubSpot deals (one "closed won"), the `sales_deals` row count and every row's `stage`, `version` and `updated_at` are unchanged, and `monthValues(...).won` is unchanged.
4. A HubSpot currency other than PKR/USD is shown as given (`amount` + `currencyCode`), and nothing is converted.

**AC7 Screens (M7)**
1. The health screen lists a HubSpot card after the mailboxes and before Salesforce. The CTO/Director see "Connect HubSpot", everyone else "View HubSpot".
2. The wizard steps for `hubspot` are `about, key, test, users, schedule`. The users step shows the suggestion, and a link needs a click.
3. Synced activity shows "HubSpot: last updated …" when HubSpot is connected, and the kind label "Meeting" for meeting items.
4. The HubSpot deals panel shows the stage label, amount + currency and close date, with a note "Shown from HubSpot. Not part of your Pipeline or targets."
5. `npm run typecheck` and `npm run lint` pass at the root, and the frontend integrations logic tests pass.

**AC8 Security (M8)**
1. `security-auditor` returns a pass for the key handling, outbound requests, data minimisation, access to deals and the migration.

## 8. Build slices

Sizes: S = up to half a day, M = about a day, L = more than a day (split before starting). Every slice ends with the workflow from your global rules: test-writer → build → verifier PASS → code-reviewer → tick here.

- [x] **Slice 0: Spike against a real HubSpot account (S, needs Q10)** (done 14 Dec 2026, see Appendix A)
  - Build: no app code. Using the scratchpad (never committed), call: owners; email/call/meeting/contact/deal search with `limit=1`; pipelines; v4 batch associations; contact batch read.
  - Record in an appendix to this file: the scopes the key needed for each endpoint (and whether read-only is possible); the real property names (`hs_email_direction`, `hs_email_status`, `hs_call_status`, `hs_meeting_outcome`, `hs_email_optout`, `hs_is_closed`, any "logged by hand" property); whether `hs_email_headers` carries a Message-ID; the rate-limit headers; and the gap between Apollo's send time and the `hs_timestamp` of the HubSpot copy.
  - Save redacted sample answers as fixtures for the fake (no real names or emails).
  - Verify: the appendix exists, and the open questions are updated with what was found.
  - If the spike shows a blocker (Service Keys not available on your tier, no read path for emails), stop and come back to you before slice 1.

- [x] **Slice 1: Contracts, migration, client, key + test connection (M)** (done 15 Dec 2026: verifier PASS, review
  fixes applied, security audit OK)
  - Also done in slice 1 (needed for the build): the frontend knows `hubspot` (card, wizard steps `about, key, test, users,
    schedule`, "It cannot read" list, daily call limit label, meeting tile shown only once HubSpot is connected).
  - Lead source `hubspot` can be read and filtered by the API, but a person cannot add, change or import a lead with it
    (`SALES_LEAD_PICKABLE_SOURCES`). Slice 5 must create HubSpot leads through its own schema, not `createSalesLeadSchema`.
  - Raw HubSpot answers use their own allow-list (`HUBSPOT_KEPT` in `rules/redact.ts`): ids, states, times, paging only.
  - Open for the owner: a rate limit on "Test connection" (it would also apply to Apollo); slice 2 needs a (time, id)
    cursor so more than 10,000 records with one time cannot stall a search.
  - Build:
    - Contracts: `hubspot` in `INTEGRATION_TOOLS`, `IntegrationTool`, `isIntegrationTool`, `isLinkedTool`; `meeting` in `INTEGRATION_ITEM_KINDS`; `hubspot` in `SALES_ACTIVITY_SOURCES` and `SALES_LEAD_SOURCES`; an optional `hubspot` block in `SalesToolStatusView`; `suggestedEmpId: string | null` on `ToolUserView`.
    - Migration `backend/prisma/migrations/2026121905xxxx_m16_hubspot/migration.sql` (after `20261218150000`), forward-only:
      - `CREATE OR REPLACE` `integration_tool_ok` to accept `'hubspot'`, keeping the `public.` helper name.
      - Re-create the `integration_tool_users_tool` CHECK to accept `'hubspot'`.
      - Add `'meeting'` to the `integration_items_kind` CHECK and `'hubspot'` to the `sales_activities_source` CHECK.
      - `ALTER TYPE sales_lead_source ADD VALUE 'hubspot'`.
      - Create the `integration_hubspot_deals` table (used in slice 6).
      - Insert the `hubspot` connection row.
      - Prisma schema updated to match.
    - `backend/src/integrations/connectors/hubspot.client.ts`: Bearer key, pacing, 429 backoff, cursor paging with the 10k restart, error mapping (401 → bad_key; 403 → not allowed, with the scope name only if it matches `^[a-z0-9._-]+$`; 5xx → unavailable).
    - `connections.service.ts` `test()` branch for HubSpot.
    - `tool-names.ts`: `toolLabel`/`toolName` return "HubSpot", `sourceOf` returns `hubspot`, `toolOrder` puts HubSpot after the mailboxes.
    - Key-rotation alert extended to `hubspot`.
    - `SyncService.run()` gets an explicit `hubspot` branch. Today the `else` falls through to the mailboxes, so this must come before it.
    - Module 15 label maps for the new lead source (`frontend/src/features/sales/logic.ts`, `types.ts`). `add-lead-sheet.tsx` does not offer `hubspot`.
  - Existing tests that pin exact lists, updated to the new list (nothing removed):
    - `packages/contracts/src/contracts.test.ts` lines ~791 and ~874.
    - `packages/contracts/src/integrations.test.ts` `isLinkedTool`.
    - `backend/src/integrations/rules/integration-rules.test.ts` (`isMailTool`, `toolOrder`).
    - `backend/test/m16-apollo-accounts.test.ts:222` (the overview now lists `hubspot`).
  - Tests: new `backend/src/integrations/connectors/hubspot.client.test.ts` (paging, 10k restart, 429, error mapping, only GET or search/batch-read POST); new `backend/test/m16-hubspot.test.ts` for AC1.1–1.7; a migration round-trip check (`pg_dump` → `pg_restore` on the test database).
  - Verify:
    - `npm run test -w @aceva/contracts`
    - `npm run test -w backend -- test/m16-hubspot.test.ts src/integrations`
    - `npm run test -w backend -- test/m16-integrations.test.ts test/m16-apollo-accounts.test.ts`
    - `npm run typecheck`

- [x] **Slice 2: Owners and linking (M)** (done 15 Dec 2026: verifier PASS, code review and security audit fixes applied; see "Slices 2-8 notes" below)
  - Build:
    - The HubSpot sync reads owners (active, plus archived to mark them gone).
    - `saveToolUsers` accepts `hubspot` (today it throws for non-Apollo tools).
    - `linkLockKey` and a one-HubSpot-seat check in `setLink`.
    - `suggestedEmpId` computed in `users()` for `hubspot` only.
  - Files: `connections.service.ts`, `sync.service.ts`, new `rules/hubspot-rules.ts` (`hubspotOwner`).
  - Tests: AC2.1–2.5 in `m16-hubspot.test.ts`; a unit test for `hubspotOwner` in a new `rules/hubspot-rules.test.ts`.
  - Verify: the commands as in slice 1.

- [ ] **Slice 3: Emails count once (M)** (DEFERRED by the owner, 14 Dec 2026: the key cannot read emails; see Appendix A)
  - Build:
    - `hubspotEmail()` in `hubspot-rules.ts`: properties `hs_timestamp`, `hs_createdate`, `hubspot_owner_id`, `hs_email_direction`, `hs_email_status`, `hs_email_from_email`, `hs_email_to_email` (first valid address). No subject.
    - `readHubspot()` in `sync.service.ts`, using the incremental window (R3) and filtering by `syncFrom`.
    - HubSpot added to `isMailTool` and to the candidate `OR` list in `IngestService.sameEmail` (via a `MAIL_TOOLS_WHERE` next to `APOLLO_TOOLS_WHERE`).
    - Back-dating guard: an `excluded` flag on `IncomingItem`, set only by HubSpot.
    - `countContacts` vouching clause gains `OR d.tool = 'hubspot'` (R6).
  - Tests:
    - Unit tests for `hubspotEmail` (each direction/status) and for `pickSameEmail` with HubSpot candidates, plus an unchanged result for Apollo-only and mailbox-only input.
    - AC3.1–3.5, 3.7–3.10 in `m16-hubspot.test.ts`.
    - The existing m16 suites.
  - Verify: the commands as in slice 1.

- [x] **Slice 4: Calls and meetings (M)** (done 15 Dec 2026: verifier PASS, code review and security audit fixes applied; see "Slices 2-8 notes" below)
  - Build:
    - `hubspotCall()` and `hubspotMeeting()`.
    - Contact emails through v4 batch associations + contact batch read.
    - The call dedupe rule (`pickSameCall`: one side HubSpot, same other-side email, within 2 min) wired into `sameEmail`'s caller for kind `call`.
    - `meeting` handled in `KIND_TEXT`/`KIND_DONE`, and meeting items skip `recordFromTool` (Q5).
    - Calls/meetings are optional reads: a 403 becomes a run note, not a failure.
  - Tests: unit tests for `pickSameCall` (including "Apollo-only input never matches"); AC3.6, AC4.1–4.2; "calls not readable → run ok with a note".
  - Verify: the commands as in slice 1.

- [x] **Slice 5: Contacts → leads (M)** (done 15 Dec 2026: verifier PASS, code review and security audit fixes applied; see "Slices 2-8 notes" below)
  - Build:
    - `hubspotContact()` (firstname + lastname, `email`, `jobtitle`, `company`, `createdate`, `hubspot_owner_id`, `hs_email_optout`).
    - The import follows `importContacts` exactly, with source `hubspot` and audit details `{ source: 'hubspot', onBehalfOf, hubspotContactId }`.
    - Contacts are optional reads.
  - Files: `sync.service.ts` (generalise `importContacts` with a `source` argument; Apollo's call keeps passing `'apollo'`, so its output is unchanged), `hubspot-rules.ts`.
  - Tests: AC5.1–5.4, and that the existing Apollo contact tests still pass.
  - Verify: the commands as in slice 1.

- [x] **Slice 6: Deals read-only (M)** (done 15 Dec 2026: verifier PASS, code review and security audit fixes applied; see "Slices 2-8 notes" below)
  - Build:
    - Pipelines read once per run, kept as a stage-id → label map.
    - Deal search: open, or closed since `syncFrom`; owner filter = linked owners.
    - Upsert into `integration_hubspot_deals` (hubspot id, name ≤200, pipeline/stage id + label, amount as text/decimal, currency code, close date, closed/won flags from the stage metadata, owner id, last modified, `seenAt`).
    - GET `/sales/hubspot-deals` with Q11's access rules (`SalesAccessService`).
    - Deals are optional reads.
  - Files: `sync.service.ts`, `hubspot-rules.ts`, `tool-activity.service.ts` (or a small `hubspot-deals.service.ts`), `sales-tools.controller.ts`, contracts (`HubspotDealView`, query schema).
  - Tests: AC6.1–6.4; the "`sales_deals` untouched" assertion compares a full row snapshot before and after.
  - Verify: the commands as in slice 1.

- [x] **Slice 7a: Screens, connection side (M)** (done 15 Dec 2026: verifier PASS, code review and security audit fixes applied; see "Slices 2-8 notes" below)
  - Build:
    - `ToolId` gains `"hubspot"`.
    - `BASE_META.hubspot` (reads / how / limits / key label "Service key", `linksUsers: true`).
    - `RANK` puts HubSpot between the mailboxes and Salesforce.
    - `STEPS.hubspot`.
    - Users step shows the suggestion.
    - `live-api.ts` mapping.
    - Mock seed row.
    - `ACTIVITY_KIND_TEXT.meeting`.
  - Before writing any frontend code, read the relevant guide in `frontend/node_modules/next/dist/docs/` (this Next.js differs from what we know; see `frontend/AGENTS.md`).
  - Files: `frontend/src/features/integrations/{types.ts,logic.ts,live-api.ts,api.ts,components/connect-wizard.tsx,components/health-screen.tsx}`, `frontend/src/mocks/seed/integrations.ts`.
  - Tests: `logic.test.ts` (`isKnownTool('hubspot')`, `sortConnections` order with HubSpot, `toolMeta('hubspot')`). AC7.1–7.2 checked with the dev server.
  - Verify: `npm run test -w aceva-digital-system-web -- src/features/integrations`, `npm run typecheck`, `npm run lint`.

- [x] **Slice 7b: Screens, sales side (S)** (done 15 Dec 2026: verifier PASS, code review and security audit fixes applied; see "Slices 2-8 notes" below)
  - Build:
    - HubSpot freshness in `synced-activity.tsx` (from the new optional `status.hubspot`).
    - The HubSpot deals panel (own deals; the manager picks a team member) with the "not part of your Pipeline or targets" note.
  - Tests: a logic test for any formatting helper; AC7.3–7.5.
  - Verify: as in 7a.

- [x] **Slice 8: Security review and full regression (S)** (done 15 Dec 2026: verifier PASS, code review and security audit fixes applied; see "Slices 2-8 notes" below)
  - Run `security-auditor` on key storage/rotation, outbound requests (GET/search only, no redirects, timeouts, size cap), data minimisation (no subject/body, redacted raw, 30-day address clearing), deal access, and the migration (restore round-trip).
  - Then run all tests and checks: `npm run test`, `npm run test -w aceva-digital-system-web`, `npm run typecheck`, `npm run lint`.
  - Verify: the auditor says YES (or every finding is fixed and it is re-run). AC8.1.

## 9. Definition of done

- Every Must acceptance criterion above has a passing automated test (backend against `aceva_m15_test` with the fake HubSpot; frontend logic tests). The command output is shown for each slice.
- The existing Module 16 suites (`m16-integrations`, `m16-apollo-accounts`) and the rest of the backend suite pass. The only edits to existing tests are the exact-list updates named in slice 1.
- With HubSpot not connected, the counts and screens for Apollo, mailboxes and MillionVerifier are the same as before (covered by the existing suites plus the "Apollo-only input unchanged" unit tests).
- The migration is forward-only and additive, has LF line endings with its checksum checked, was applied only to local databases, and has passed a dump/restore round-trip. Nothing was run against Supabase.
- Aceva never sends anything to HubSpot except GET and read-only search/batch-read POSTs (asserted in tests).
- The verifier says PASS for each slice, Critical code-review items are fixed, and the security auditor says YES.
- Every slice box above is ticked, and the slice 0 appendix records what the real HubSpot account showed.

## Appendix A: Spike findings (filled in by slice 0)

Run 14 December 2026 against a free HubSpot developer test account, read-only (GET and search only), with a Service Key
holding `crm.objects.owners.read`, `crm.objects.contacts.read`, `crm.objects.deals.read` (the only scopes the picker
offered; HubSpot's token-info endpoint confirmed exactly these plus `oauth`). Script: scratchpad `hubspot/spike.mjs`.

| Read | Result |
|---|---|
| Owners `GET /crm/v3/owners`, `GET /crm/owners/2026-03` | 200. Fields: id, email, type, firstName, lastName, userId, userIdIncludingInactive, createdAt, updatedAt, archived. |
| Calls search + `GET /crm/objects/2026-03/calls` | 200. hs_call_direction, hs_call_status, hs_call_duration, hs_timestamp, hubspot_owner_id all exist (sample calls: status QUEUED, owner empty). |
| Meetings search + 2026-03 | 200. hs_meeting_outcome, hs_meeting_start_time exist. |
| Contacts search + 2026-03 | 200. email, createdate, hubspot_owner_id, **hs_email_optout** exist. |
| Deals search + 2026-03 | 200 (0 deals in the test account). dealstage, pipeline, amount, deal_currency_code, closedate, hs_is_closed, hs_is_closed_won exist. |
| Pipelines `GET /crm/v3/pipelines/deals` | 200: 1 pipeline, 7 stages. |
| v4 associations calls/meetings -> contacts | 200: every sample call and meeting has its contact. |
| **Emails** search, `GET /crm/objects/2026-03/emails`, email properties | **403 MISSING_SCOPES**; the schema call says it "requires one of [connected-email-data-access]". No email scope was offered for the Service Key. |

Other findings:
- Calls and meetings carry source properties (`hs_engagement_source`, `hs_object_source`, `hs_object_source_label`,
  `hs_object_source_id`, `hs_call_source`, `hs_meeting_source`): usable to tell hand-logged activity and activity copied in
  by Apollo's HubSpot sync (Q6, R2). Calls also have `hs_conversation_thread_id`.
- Contacts carry `hs_email_open`, `hs_email_click`, `hs_email_first_reply_date`, `hs_email_last_reply_date` (counts and
  dates on the contact, readable without the email scope).
- Rate headers on non-search answers: max 100 per 10 s, daily 250,000. Search answers carry the daily headers only.
- The date-based 2026-03 paths work for owners, calls, meetings, contacts and deals.

**Blocker for emails (stop point of slice 0):** reading HubSpot email records needs a scope the Service Key picker did not
offer (`sales-email-read` and/or `connected-email-data-access`).

**Owner decision (14 December 2026): build without HubSpot emails.** v1 reads owners, calls, meetings, contacts and deals.
Emails stay counted through Apollo and the outreach mailboxes (Apollo also copies its emails into HubSpot). HubSpot
emails move to "Could" (a later slice, once a key with an email scope exists). Consequences: slice 3 is deferred; the
shared counting SQL (R6) and the email dedupe with Apollo/mailboxes are not touched; "Test connection" reports emails as
not readable with this key.

## Slices 2-8 notes (15 Dec 2026)

- Built in batches for speed (owner approved): 2, then 4+5+6, then 7a+7b, then 8. Each batch had test-writer, verifier (PASS), code review and security audit (OK to ship).
- Review fixes: a call logged long after it happened never hides Apollo's copy; a HubSpot call under 2 hours old with no contact yet waits for a later sync (then counts, with or without an email); contacts are searched only for linked owners and contacts are read only for new calls; deals that HubSpot no longer returns, deals of an unlinked or leaving owner, all deals when the deals read is refused, and all deals when HubSpot is removed are deleted; unchanged deals are not rewritten; the deals list says when it is cut at 500 and is empty while HubSpot is off; Apollo calls are compared with HubSpot only once HubSpot has sent a call.
- Security: deal amounts are rounded on the digits (never a float) and an amount or date that cannot be stored is left empty, so one odd deal cannot stop the sync.
- AC2.4 is proven with waiting calls, not emails (emails are deferred, slice 3).
- Still open for the owner: a rate limit on "Test connection" (would also cover Apollo); deals sync treats a read cut at HubSpot's 50,000-record limit as complete (only very large accounts); pre-existing npm audit findings; AC7.1/7.2 checked by reading code, not yet clicked through in the dev server.
