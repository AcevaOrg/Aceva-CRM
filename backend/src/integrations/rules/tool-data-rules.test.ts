import { describe, expect, it } from 'vitest';
import { apolloCall, apolloContact, apolloMessage, apolloUser } from './apollo-rules';
import { decodeHeaderWords, parseAddresses, readMailHeader, type MailHeader } from './mail-rules';

const SEEN = new Date('2026-12-08T12:00:00Z');
const message = {
  id: 'm1',
  user_id: 'u1',
  to_email: 'Lead@Acme.test',
  from_email: 'Hira@aceva-mail.test',
  completed_at: '2026-12-08T09:00:00Z',
  status: 'completed',
  subject: 'never read',
  body_html: 'never read',
};
const flags = { bounced: false, unsubscribed: false };

describe('Apollo answers', () => {
  it('turns a sent email into one send, with the addresses lower-cased', () => {
    const facts = apolloMessage(message, flags, SEEN);
    expect(facts.items).toEqual([
      { externalId: 'msg:m1:sent', kind: 'email_sent', occurredAt: new Date(message.completed_at), externalUserId: 'u1', contactEmail: 'lead@acme.test', mailboxAddress: 'hira@aceva-mail.test' },
    ]);
    expect(facts.unsubscribedEmail).toBeNull();
    expect(JSON.stringify(facts)).not.toContain('never read');
  });

  it('adds a bounce on the day of the send and a reply at the time it was first seen', () => {
    const facts = apolloMessage({ ...message, replied: true }, { bounced: true, unsubscribed: false }, SEEN);
    expect(facts.items.map((i) => [i.externalId, i.kind, i.occurredAt.toISOString()])).toEqual([
      ['msg:m1:sent', 'email_sent', '2026-12-08T09:00:00.000Z'],
      ['msg:m1:bounce', 'bounce', '2026-12-08T09:00:00.000Z'],
      ['msg:m1:reply', 'reply', SEEN.toISOString()],
    ]);
  });

  it('does not count an out-of-office answer, and reports an unsubscribe', () => {
    expect(apolloMessage({ ...message, replied: true, reply_class: 'out_of_office' }, flags, SEEN).items).toHaveLength(1);
    expect(apolloMessage({ ...message, reply_class: 'willing_to_meet' }, flags, SEEN).items.map((i) => i.kind)).toEqual(['email_sent', 'reply']);
    expect(apolloMessage({ ...message, reply_class: 'unsubscribe' }, flags, SEEN).unsubscribedEmail).toBe('lead@acme.test');
    expect(apolloMessage(message, { bounced: false, unsubscribed: true }, SEEN).unsubscribedEmail).toBe('lead@acme.test');
  });

  it('ignores an email that was not sent yet, and records with missing ids', () => {
    expect(apolloMessage({ ...message, completed_at: null }, flags, SEEN).items).toEqual([]);
    expect(apolloMessage({ ...message, user_id: undefined }, flags, SEEN).items).toEqual([]);
    expect(apolloCall({ id: 'c1', user_id: 'u1' })).toBeNull();
    expect(apolloUser({ id: 'u1' })).toBeNull();
    expect(apolloContact({ id: 'k1', owner_id: 'u1', email: 'not an email', created_at: SEEN.toISOString(), name: 'X' })).toBeNull();
  });

  it('skips a record with an oversized id, which could otherwise stop every later sync', () => {
    const long = 'x'.repeat(101);
    expect(apolloMessage({ ...message, id: long }, flags, SEEN).items).toEqual([]);
    expect(apolloCall({ id: long, user_id: 'u1', start_time: SEEN.toISOString() })).toBeNull();
    expect(apolloUser({ id: long, email: 'a@b.test' })).toBeNull();
  });

  it('reads users, calls and new contacts', () => {
    expect(apolloUser({ id: 'u1', first_name: 'Hira', last_name: 'Baig', email: 'HIRA@aceva.test' })).toEqual({ externalUserId: 'u1', name: 'Hira Baig', email: 'hira@aceva.test', deleted: false });
    expect(apolloCall({ id: 'c1', user_id: 'u1', start_time: SEEN.toISOString(), contact: { email: 'Lead@Acme.test' } })).toMatchObject({ externalId: 'call:c1', kind: 'call', contactEmail: 'lead@acme.test', mailboxAddress: null });
    expect(apolloContact({ id: 'k1', owner_id: 'u1', email: 'New@Acme.test', name: 'New Person', title: 'CEO', organization_name: 'Acme', created_at: SEEN.toISOString() })).toMatchObject({ email: 'new@acme.test', company: 'Acme', title: 'CEO' });
  });
});

describe('outreach mailbox headers (sender, receiver, date and subject only)', () => {
  const OWN = 'hira@aceva-mail.test';
  const mail = (over: Partial<MailHeader>): MailHeader => ({ folder: 'inbox', uid: 1, messageId: '<1@x>', from: 'Lead <lead@acme.test>', to: OWN, subject: 'Re: your website', date: SEEN, ...over });

  it('reads addresses, also with a comma or an @ inside the display name', () => {
    expect(parseAddresses('"Khan, Ayesha @ Acme" <AYESHA@acme.test>, bob@other.test')).toEqual(['ayesha@acme.test', 'bob@other.test']);
    expect(parseAddresses('undisclosed-recipients:;')).toEqual([]);
  });

  it('decodes encoded subjects', () => {
    expect(decodeHeaderWords('=?UTF-8?B?UmU6IEhlbGxv?=')).toBe('Re: Hello');
    expect(decodeHeaderWords('=?utf-8?Q?Re=3A_caf=C3=A9?=')).toBe('Re: café');
  });

  it('counts mail sent to someone outside, not mail between colleagues', () => {
    expect(readMailHeader(mail({ folder: 'sent', from: OWN, to: 'boss@aceva-mail.test, lead@acme.test', subject: 'Hello' }), OWN)).toEqual({ kind: 'email_sent', contactEmail: 'lead@acme.test', onlyIfLead: false });
    expect(readMailHeader(mail({ folder: 'sent', from: OWN, to: 'boss@aceva-mail.test' }), OWN)).toBeNull();
  });

  it('counts a reply; an inbound email without "Re:" only when the sender is a lead', () => {
    expect(readMailHeader(mail({}), OWN)).toEqual({ kind: 'reply', contactEmail: 'lead@acme.test', onlyIfLead: false });
    expect(readMailHeader(mail({ subject: '=?utf-8?Q?AW=3A_Angebot?=' }), OWN)?.onlyIfLead).toBe(false);
    expect(readMailHeader(mail({ subject: 'Question about pricing' }), OWN)).toEqual({ kind: 'reply', contactEmail: 'lead@acme.test', onlyIfLead: true });
  });

  it('counts a failed delivery as a bounce, not a delay or another system notice', () => {
    const daemon = 'Mail Delivery System <MAILER-DAEMON@mx.test>';
    expect(readMailHeader(mail({ from: daemon, subject: 'Undelivered Mail Returned to Sender' }), OWN)).toEqual({ kind: 'bounce', contactEmail: null, onlyIfLead: false });
    expect(readMailHeader(mail({ from: daemon, subject: 'Delivery Status Notification (Failure)' }), OWN)?.kind).toBe('bounce');
    expect(readMailHeader(mail({ from: daemon, subject: 'Warning: could not send message, delivery delayed' }), OWN)).toBeNull();
    expect(readMailHeader(mail({ from: daemon, subject: 'Your mailbox is almost full' }), OWN)).toBeNull();
  });

  it('believes only the mail system about a bounce, and only the company about sent mail', () => {
    expect(readMailHeader(mail({ from: 'rival@elsewhere.test', subject: 'Undeliverable: your offer' }), OWN)?.kind).not.toBe('bounce');
    expect(readMailHeader(mail({ folder: 'sent', from: 'someone@else.test', to: 'lead@acme.test' }), OWN)).toBeNull();
    expect(readMailHeader(mail({ folder: 'sent', from: 'Hira <hira.baig@aceva-mail.test>', to: 'lead@acme.test', subject: 'Hello' }), OWN)?.kind).toBe('email_sent');
  });

  it('looks at only the start of a huge header', () => {
    const started = Date.now();
    expect(readMailHeader(mail({ from: 'a'.repeat(500_000), subject: 'b'.repeat(500_000) }), OWN)).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('ignores automatic answers, newsletters and colleagues', () => {
    expect(readMailHeader(mail({ subject: 'Automatic reply: your website' }), OWN)).toBeNull();
    expect(readMailHeader(mail({ subject: 'Re: Out of office until Monday' }), OWN)).toBeNull();
    expect(readMailHeader(mail({ from: 'no-reply@shop.test' }), OWN)).toBeNull();
    expect(readMailHeader(mail({ from: 'boss@aceva-mail.test' }), OWN)).toBeNull();
  });
});
