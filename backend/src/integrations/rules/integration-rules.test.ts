import { describe, expect, it } from 'vitest';
import { bounceRatePct, creditRunwayDays, creditsUsedPerDay, overBounceLimit } from './health-rules';
import { holderAt, pickSameEmail, type DuplicateCandidate, type SameEmailFacts } from './item-rules';
import { HUBSPOT_KEPT, redactRaw } from './redact';
import { afterRun, keyRotationDueAt, statusOf } from './sync-rules';
import { isMailTool, sourceOf, toolLabel, toolName, toolOrder } from './tool-names';

const at = (iso: string) => new Date(iso);
const NOW = at('2026-12-08T09:00:00Z');
const minutes = (d: Date) => (d.getTime() - NOW.getTime()) / 60_000;

describe('retries (plan: after 1, 5 and 15 minutes, then the CTO is alerted)', () => {
  it('a success clears the count and waits the normal interval', () => {
    const next = afterRun(true, 3, NOW, 30);
    expect(next).toMatchObject({ attempt: 0, result: 'ok', retriesRanOut: false });
    expect(minutes(next.nextSyncAt)).toBe(30);
  });

  it('retries after 1, 5 and 15 minutes, alerts once, then keeps the normal interval', () => {
    let attempt = 0;
    const seen: Array<[string, number, boolean]> = [];
    for (let i = 0; i < 6; i++) {
      const next = afterRun(false, attempt, NOW, 15);
      attempt = next.attempt;
      seen.push([next.result, minutes(next.nextSyncAt), next.retriesRanOut]);
    }
    expect(seen).toEqual([
      ['retrying', 1, false],
      ['retrying', 5, false],
      ['retrying', 15, false],
      ['failed', 15, true],
      ['failed', 15, false],
      ['failed', 15, false],
    ]);
  });

  it('shows a status from what is saved and how the last sync went', () => {
    const base = { configured: true, enabled: true, paused: false, failingSince: null };
    expect(statusOf({ ...base, configured: false })).toBe('not_connected');
    expect(statusOf({ ...base, enabled: false })).toBe('off');
    expect(statusOf({ ...base, paused: true, failingSince: NOW })).toBe('paused');
    expect(statusOf({ ...base, failingSince: NOW })).toBe('failing');
    expect(statusOf(base)).toBe('working');
  });

  it('asks for a new Apollo key after 90 days', () => {
    expect(keyRotationDueAt(at('2026-12-01T00:00:00Z')).toISOString()).toBe('2027-03-01T00:00:00.000Z');
  });
});

describe('who a tool item belongs to', () => {
  const links = [
    { employeeId: 'amna', linkedAt: at('2026-12-01T00:00:00Z'), closedAt: at('2026-12-05T00:00:00Z') },
    { employeeId: 'bilal', linkedAt: at('2026-12-07T00:00:00Z'), closedAt: null },
  ];

  it('belongs to whoever held the seat then, even when it arrives late', () => {
    expect(holderAt(links, at('2026-12-04T10:00:00Z'))).toBe('amna');
    expect(holderAt(links, at('2026-11-30T10:00:00Z'))).toBe('amna'); // it waited, then went to the first holder
  });

  it('goes to the current holder from then on, and waits when there is none', () => {
    expect(holderAt(links, at('2026-12-06T10:00:00Z'))).toBe('bilal');
    expect(holderAt(links, at('2026-12-09T10:00:00Z'))).toBe('bilal');
    expect(holderAt(links.slice(0, 1), at('2026-12-06T10:00:00Z'))).toBeNull();
    expect(holderAt([], NOW)).toBeNull();
  });

  it('with several earlier holders, picks the one of that time', () => {
    const three = [
      { employeeId: 'c', linkedAt: at('2026-12-05T00:00:00Z'), closedAt: at('2026-12-09T00:00:00Z') },
      { employeeId: 'a', linkedAt: at('2026-11-01T00:00:00Z'), closedAt: at('2026-12-02T00:00:00Z') },
      { employeeId: 'b', linkedAt: at('2026-12-02T00:00:00Z'), closedAt: at('2026-12-05T00:00:00Z') },
    ];
    expect(holderAt(three, at('2026-12-01T00:00:00Z'))).toBe('a');
    expect(holderAt(three, at('2026-12-03T00:00:00Z'))).toBe('b');
    expect(holderAt(three, at('2026-12-06T00:00:00Z'))).toBe('c');
  });
});

describe('the same email seen by Apollo and by the mailbox counts once', () => {
  const sent: SameEmailFacts = { tool: 'mailboxes', kind: 'email_sent', occurredAt: NOW, mailboxAddress: 'sales@aceva-mail.test', contactEmail: 'lead@acme.test' };
  const candidate = (over: Partial<DuplicateCandidate> = {}): DuplicateCandidate => ({ ...sent, tool: 'apollo', id: 'x', ...over });
  const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

  it('matches the nearest one within 15 minutes', () => {
    expect(pickSameEmail(sent, [candidate({ id: 'far', occurredAt: later(12) }), candidate({ id: 'near', occurredAt: later(-2) })])).toBe('near');
  });

  it('never matches the same tool, another mailbox, another contact, another kind or a late one', () => {
    for (const other of [
      candidate({ tool: 'mailboxes' }),
      candidate({ mailboxAddress: 'other@aceva-mail.test' }),
      candidate({ contactEmail: 'someone@else.test' }),
      candidate({ contactEmail: null }),
      candidate({ kind: 'reply' }),
      candidate({ occurredAt: later(16) }),
    ]) {
      expect(pickSameEmail(sent, [other])).toBeNull();
    }
  });

  it('allows a bounce notice that names no recipient, and a reply seen days later', () => {
    expect(pickSameEmail({ ...sent, kind: 'bounce', contactEmail: null }, [candidate({ kind: 'bounce', occurredAt: later(-600) })])).toBe('x');
    expect(pickSameEmail({ ...sent, kind: 'reply' }, [candidate({ kind: 'reply', occurredAt: later(48 * 60) })])).toBe('x');
    expect(pickSameEmail({ ...sent, kind: 'reply', contactEmail: null }, [candidate({ kind: 'reply' })])).toBeNull();
  });

  it('calls and checks are never merged, nor items without a mailbox', () => {
    expect(pickSameEmail({ ...sent, kind: 'call' }, [candidate({ kind: 'call' })])).toBeNull();
    expect(pickSameEmail({ ...sent, mailboxAddress: null }, [candidate({ mailboxAddress: null })])).toBeNull();
  });

  it('Option B: the same email seen through two Apollo accounts, or an added account and a mailbox, counts once', () => {
    const viaSara: SameEmailFacts = { ...sent, tool: 'apollo-sara' };
    // Account "apollo-sara" sees an email the first account already reported.
    expect(pickSameEmail(viaSara, [candidate({ tool: 'apollo', id: 'first' })])).toBe('first');
    // The mailbox sees an email only the added account reported.
    expect(pickSameEmail(sent, [candidate({ tool: 'apollo-sara', id: 'sara' })])).toBe('sara');
    // Never against its own account, and never against MillionVerifier.
    expect(pickSameEmail(viaSara, [candidate({ tool: 'apollo-sara' })])).toBeNull();
    expect(pickSameEmail(viaSara, [candidate({ tool: 'millionverifier' })])).toBeNull();
    // A name that breaks the naming rule is not an Apollo account.
    expect(pickSameEmail(sent, [candidate({ tool: 'apollo-X' as never })])).toBeNull();
  });
});

describe('Option B: connection names', () => {
  it('labels each Apollo account with its team, and gives every Apollo account the same source', () => {
    expect(toolLabel('apollo')).toBe('Apollo');
    expect(toolLabel('apollo', 'Team Ali')).toBe('Apollo (Team Ali)');
    expect(toolLabel('apollo-sara', 'Team Sara')).toBe('Apollo (Team Sara)');
    expect(toolLabel('apollo-sales-01')).toBe('Apollo (sales-01)');
    expect(toolLabel('millionverifier')).toBe('MillionVerifier');
    expect(toolLabel('mailboxes')).toBe('Outreach mailboxes');
    for (const t of ['apollo', 'apollo-sara']) {
      expect(sourceOf(t)).toBe('apollo');
      expect(toolName(t)).toBe('Apollo');
    }
    expect(sourceOf('mailboxes')).toBe('mailbox');
  });

  it('names HubSpot as HubSpot everywhere, with its own source', () => {
    expect(toolLabel('hubspot')).toBe('HubSpot');
    expect(toolLabel('hubspot', 'ignored')).toBe('HubSpot');
    expect(toolName('hubspot')).toBe('HubSpot');
    expect(sourceOf('hubspot')).toBe('hubspot');
  });

  it('every Apollo account and the mailboxes see emails; MillionVerifier does not', () => {
    expect(['apollo', 'apollo-team2', 'mailboxes'].map(isMailTool)).toEqual([true, true, true]);
    expect(['millionverifier', 'apollo-', 'apollox', 'salesforce', 'hubspot'].map(isMailTool)).toEqual([false, false, false, false, false]);
  });

  it('shows the first Apollo account first, the added ones by name, then MillionVerifier, the mailboxes and HubSpot', () => {
    expect(['mailboxes', 'apollo-zed', 'millionverifier', 'apollo', 'apollo-ann'].sort(toolOrder)).toEqual(['apollo', 'apollo-ann', 'apollo-zed', 'millionverifier', 'mailboxes']);
    expect(['hubspot', 'mailboxes', 'apollo-zed', 'millionverifier', 'apollo'].sort(toolOrder)).toEqual(['apollo', 'apollo-zed', 'millionverifier', 'mailboxes', 'hubspot']);
  });
});

describe('bounce rates and MillionVerifier credits', () => {
  it('alerts only above the limit, compared exactly', () => {
    expect(bounceRatePct(0, 0)).toBeNull();
    expect(bounceRatePct(200, 7)).toBe(3.5);
    expect(overBounceLimit(100, 3, 3)).toBe(false);
    expect(overBounceLimit(100, 4, 3)).toBe(true);
    expect(overBounceLimit(1000, 31, 3)).toBe(true);
    expect(overBounceLimit(0, 1, 3)).toBe(false);
  });

  it('works out the burn rate, ignoring top-ups', () => {
    const reading = (day: number, left: number) => ({ at: at(`2026-12-0${day}T09:00:00Z`), creditsLeft: left });
    expect(creditsUsedPerDay([reading(8, 100)], NOW)).toBeNull();
    expect(creditsUsedPerDay([reading(6, 1000), reading(7, 900), reading(8, 700)], NOW)).toBe(150);
    expect(creditsUsedPerDay([reading(6, 100), reading(7, 5000), reading(8, 4800)], NOW)).toBe(100);
    expect(creditRunwayDays(900, 150)).toBe(6);
    expect(creditRunwayDays(900, 0)).toBeNull();
    expect(creditRunwayDays(null, 100)).toBeNull();
  });
});

describe('raw answers are kept without any message text or secret', () => {
  it('keeps only the listed fields: a new or free-text field is dropped', () => {
    const kept = redactRaw({ phone_calls: [{ id: '3', user_id: 'u', outcome: 'Said call back', phone_number: '+92 300 0000000', linkedin_url: 'https://x', name: 'A Person' }] });
    expect(kept).toEqual({ phone_calls: [{ id: '3', user_id: 'u' }] });
  });

  it('drops every text-bearing and secret field, at any depth', () => {
    const kept = redactRaw({
      emailer_messages: [{ id: '1', user_id: 'u', to_email: 'a@b.test', subject: 'Secret offer', body_html: '<p>x</p>', body_text: 'x', snippet: 'x', replied: true }],
      phone_calls: [{ id: '2', note: 'private', transcript: 'private', recording_url: 'https://x', duration: 3 }],
      api_key: 'abc',
      nested: { Authorization: 'x', message_content: 'x', description: 'x', long: 'y'.repeat(400) },
    });
    const text = JSON.stringify(kept);
    for (const gone of ['Secret offer', 'private', '<p>', 'abc', 'https://x', 'yyyyyyyy']) expect(text).not.toContain(gone);
    expect(kept).toMatchObject({ emailer_messages: [{ id: '1', user_id: 'u', to_email: 'a@b.test', replied: true }], phone_calls: [{ id: '2', duration: 3 }] });
  });
});

describe('HubSpot raw answers keep ids, states, times and paging only', () => {
  it('drops names, deal names, amounts, call and meeting text and recording links', () => {
    const kept = redactRaw(
      {
        results: [
          { id: '7', email: 'owner@aceva.test', firstName: 'Hira', lastName: 'Khan', userId: 9, archived: false, createdAt: '2026-12-01T00:00:00Z' },
          {
            id: '8',
            properties: { hs_timestamp: '2026-12-01T10:00:00Z', hubspot_owner_id: '7', hs_call_status: 'COMPLETED', hs_call_body: 'secret notes', hs_call_recording_url: 'https://rec', dealname: 'Big deal', amount: '5000' },
          },
        ],
        paging: { next: { after: '200', link: 'https://api.hubapi.com/x?after=200' } },
      },
      0,
      HUBSPOT_KEPT,
    );
    expect(kept).toEqual({
      results: [
        { id: '7', email: 'owner@aceva.test', userId: 9, archived: false, createdAt: '2026-12-01T00:00:00Z' },
        { id: '8', properties: { hs_timestamp: '2026-12-01T10:00:00Z', hubspot_owner_id: '7', hs_call_status: 'COMPLETED' } },
      ],
      paging: { next: { after: '200' } },
    });
  });

  it('leaves Apollo answers to the Apollo list (HubSpot keys are not kept there)', () => {
    expect(redactRaw({ results: [{ id: '1' }], paging: {}, users: [{ id: '2', name: 'x' }] })).toEqual({ users: [{ id: '2' }] });
  });
});
