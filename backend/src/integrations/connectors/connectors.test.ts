import { Duplex, PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { FakeMailServer, FakeTools } from '../../../test/helpers/sales-tools';
import { ApolloClient } from './apollo.client';
import { ImapReader, imapDate, parseHeaderBlock, parseInternalDate, readMailbox } from './imap-reader';
import { isPublicAddress } from './mail-connector';
import { MillionVerifierClient } from './millionverifier.client';
import { safeMessage, ToolError } from './tool-error';
import { readCapped, type ToolFetch } from './tool-http';

const answering = (status: number, body: string): ToolFetch => async () => ({ status, headers: { get: () => null }, text: async () => body });

async function failure(run: Promise<unknown>): Promise<ToolError> {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(ToolError);
    return error as ToolError;
  }
  throw new Error('expected a failure');
}

describe('Apollo client (read only)', () => {
  it('sends the key in a header, never in the address, and reads the rate limit', async () => {
    const tools = new FakeTools();
    const client = new ApolloClient(tools.fetch);
    const session = client.session(tools.apollo.key);
    await client.health(session);
    await client.users(session);
    await client.messages(session, 'delivered', '2026-12-01', '2026-12-09');
    expect(tools.requests.every((r) => r.headers['x-api-key'] === tools.apollo.key && !r.url.toString().includes(tools.apollo.key))).toBe(true);
    expect(session.usage).toEqual({ limit: 600, used: 10 });
    expect(tools.requests.every((r) => r.method === 'GET')).toBe(true);
    const query = tools.requests.at(-1)!.url.searchParams;
    expect(query.get('emailer_message_date_range_mode')).toBe('completed_at');
    expect(query.get('emailer_message_date_range[min]')).toBe('2026-12-01');
  });

  it('tells a bad key, a busy limit and an outage apart, in safe words', async () => {
    const tools = new FakeTools();
    const client = new ApolloClient(tools.fetch);
    expect((await failure(client.health(client.session('wrong-key-0000000')))).code).toBe('bad_key');
    tools.apollo.down = true;
    expect((await failure(client.users(client.session(tools.apollo.key)))).code).toBe('unavailable');
    const limited = new ApolloClient(answering(429, '{}'));
    expect((await failure(limited.users(limited.session('k')))).code).toBe('rate_limited');
    const garbage = new ApolloClient(answering(200, '<html>'));
    expect((await failure(garbage.users(garbage.session('k')))).code).toBe('bad_response');
  });

  it('keeps syncing emails when the key cannot read calls or contacts', async () => {
    const client = new ApolloClient(answering(403, '{}'));
    expect(await client.calls(client.session('k'), new Date())).toBeNull();
    expect(await client.contacts(client.session('k'), new Date())).toBeNull();
    expect((await failure(client.users(client.session('k')))).code).toBe('bad_key');
  });

  it('stops reading a newest-first list at the first older record', async () => {
    const tools = new FakeTools();
    tools.apollo.calls = [
      { id: 'new', start_time: '2026-12-08T10:00:00Z' },
      { id: 'old', start_time: '2026-11-01T10:00:00Z' },
    ];
    const client = new ApolloClient(tools.fetch);
    expect((await client.calls(client.session(tools.apollo.key), new Date('2026-12-01T00:00:00Z')))!.map((c) => c.id)).toEqual(['new']);
  });
});

describe('MillionVerifier client', () => {
  it('maps the results and the credits left (each result kept as MillionVerifier gave it; risky is never made invalid)', async () => {
    const tools = new FakeTools();
    const client = new MillionVerifierClient(tools.fetch);
    for (const [word, expected] of [['ok', 'valid'], ['catch_all', 'catch_all'], ['unknown', 'unknown'], ['invalid', 'invalid'], ['disposable', 'disposable']]) {
      tools.millionVerifier.results.set(`${word}@acme.test`, word);
      expect((await client.check(tools.millionVerifier.key, `${word}@acme.test`)).result).toBe(expected);
    }
    expect(await client.credits(tools.millionVerifier.key)).toBe(4995);
    tools.millionVerifier.credits = 0;
    expect((await failure(client.check(tools.millionVerifier.key, 'a@acme.test'))).code).toBe('no_credits');
    expect((await failure(client.credits('wrong-key-0000000'))).code).toBe('bad_key');
  });

  it('never puts the key (which is part of the address) into an error', async () => {
    const key = 'secret-key-in-the-address';
    const broken: ToolFetch = async (url) => {
      throw new Error(`connect failed: ${url}`);
    };
    const error = await failure(new MillionVerifierClient(broken).check(key, 'a@acme.test'));
    expect(`${error.message} ${safeMessage(error)} ${error.stack}`).not.toContain(key);
    expect(safeMessage(new Error(`boom ${key}`))).not.toContain(key);
  });
});

describe('read-only IMAP reader', () => {
  const when = new Date('2026-12-08T09:15:00Z');
  const mail = (uid: number, over = {}) => ({ uid, from: 'lead@acme.test', to: 'hira@aceva-mail.test', subject: 'Re: hi', date: when, messageId: `<${uid}@acme.test>`, body: 'TOP SECRET', ...over });

  it('reads five header fields with read-only commands only, and never a message body', async () => {
    const server = new FakeMailServer();
    server.inbox = [mail(3)];
    server.sent = [mail(9, { from: 'hira@aceva-mail.test', to: 'lead@acme.test' })];
    const reader = await ImapReader.over(await server.open());
    await reader.login('hira@aceva-mail.test', server.password);
    const read = await readMailbox(reader, {}, new Date('2026-12-08T00:00:00Z'));
    await reader.logout();
    expect(read.headers.map((h) => [h.folder, h.uid, h.from, h.date.toISOString()])).toEqual([
      ['inbox', 3, 'lead@acme.test', when.toISOString()],
      ['sent', 9, 'hira@aceva-mail.test', when.toISOString()],
    ]);
    expect(read.state).toEqual({ inbox: { uidValidity: 7, lastUid: 3 }, sent: { uidValidity: 7, lastUid: 9 } });
    const verbs = server.commands.map((c) => c.split(' ').slice(1, 3).join(' ').replace(/ ["(].*/, ''));
    expect(verbs.every((v) => /^(LOGIN|LIST|EXAMINE|UID SEARCH|UID FETCH|LOGOUT)/.test(v))).toBe(true);
    for (const fetch of server.commands.filter((c) => c.includes('UID FETCH'))) {
      expect(fetch).toContain('BODY.PEEK[HEADER.FIELDS (FROM TO DATE SUBJECT MESSAGE-ID)]');
      expect(fetch).not.toMatch(/BODY\[|RFC822|BODY\.PEEK\[\]|TEXT\]/);
    }
  });

  it('carries on after the last message read, and never reads anything older than wanted', async () => {
    const server = new FakeMailServer();
    server.inbox = [mail(1, { date: new Date('2026-12-01T00:00:00Z') }), mail(2), mail(4)];
    const first = await ImapReader.over(await server.open());
    await first.login('hira@aceva-mail.test', server.password);
    const read = await readMailbox(first, { inbox: { uidValidity: 7, lastUid: 2 } }, new Date('2026-12-08T00:00:00Z'));
    expect(read.headers.map((h) => h.uid)).toEqual([4]);
    const again = await readMailbox(first, { inbox: { uidValidity: 99, lastUid: 2 } }, new Date('2026-12-08T00:00:00Z'));
    expect(again.headers.map((h) => h.uid)).toEqual([2, 4]); // the folder was renumbered: read by date again, without the old one
  });

  it('refuses a wrong password in safe words', async () => {
    const server = new FakeMailServer();
    const reader = await ImapReader.over(await server.open());
    const error = await failure(reader.login('hira@aceva-mail.test', 'wrong-pass-123'));
    expect(error.code).toBe('bad_login');
    expect(error.message).not.toContain('wrong-pass-123');
    expect((await failure(reader.login('a\r\nA1 DELETE INBOX', 'x'))).code).toBe('bad_login');
    expect(server.commands.some((c) => c.includes('DELETE'))).toBe(false);
  });

  it('reads IMAP dates and folded headers', () => {
    expect(parseInternalDate(' 8-Dec-2026 14:15:00 +0500')?.toISOString()).toBe('2026-12-08T09:15:00.000Z');
    expect(parseInternalDate('nonsense')).toBeNull();
    expect(imapDate(new Date('2026-12-07T23:00:00Z'))).toBe('7-Dec-2026');
    expect(parseHeaderBlock('Subject: a long\r\n subject\r\nFrom: a@b.test\r\n')).toEqual({ subject: 'a long subject', from: 'a@b.test' });
  });
});

/** A mail server that greets, then answers every command with whatever `answer` writes. */
function hostile(answer: (send: (text: string) => void) => void): Duplex {
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  const send = (text: string) => void (toClient.writableEnded || toClient.write(text));
  toServer.on('data', () => answer(send));
  process.nextTick(() => send('* OK ready\r\n'));
  return Duplex.from({ readable: toClient, writable: toServer });
}

describe('a hostile mail server cannot use up memory or time', () => {
  it('is cut off when it sends far more than was asked for', async () => {
    const reader = await ImapReader.over(hostile((send) => send('x'.repeat(5 * 1024 * 1024))));
    expect((await failure(reader.login('a@b.test', 'password-1'))).message).toContain('far more');
  });

  it('is cut off when it never stops answering one command', async () => {
    const reader = await ImapReader.over(hostile((send) => send('* 1 EXISTS\r\n'.repeat(6000))));
    expect((await failure(reader.folders())).message).toContain('far more');
  });

  it('is given up on when it is too slow, however it dribbles', async () => {
    const reader = await ImapReader.over(hostile(() => undefined), 80);
    expect((await failure(reader.login('a@b.test', 'password-1'))).message).toBe('The mail server was too slow');
  });

  it('and a tool answer is cut off while it arrives', async () => {
    let sent = 0;
    async function* endless() {
      for (;;) {
        sent++;
        yield new Uint8Array(1000);
      }
    }
    expect((await failure(readCapped(endless(), 5000))).code).toBe('bad_response');
    expect(sent).toBeLessThan(10);
  });
});

describe('a mail server must be on the public internet', () => {
  it('refuses this machine, private networks and reserved ranges', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '2002:7f00:1::', '::7f00:1', 'imap.example.com']) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ['8.8.8.8', '145.14.152.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(isPublicAddress(address), address).toBe(true);
  });
});
