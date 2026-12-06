import { PassThrough, Duplex } from 'node:stream';
import { MailConnector } from '../../src/integrations/connectors/mail-connector';
import { ToolError } from '../../src/integrations/connectors/tool-error';
import type { ToolFetch } from '../../src/integrations/connectors/tool-http';

/**
 * Saved sample answers in place of the real sales tools (plan section 24: "Apollo and MillionVerifier connections against
 * a test account and saved sample answers"). No test ever calls a real tool or a real mail server.
 */

export interface FakeRequest {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

export interface FakeAnswer {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** One pretend Apollo account: its key and what it holds. */
export interface FakeApolloAccount {
  key: string;
  down: boolean;
  users: Array<Record<string, unknown>>;
  delivered: Array<Record<string, unknown>>;
  bounced: Array<Record<string, unknown>>;
  unsubscribed: Array<Record<string, unknown>>;
  calls: Array<Record<string, unknown>>;
  contacts: Array<Record<string, unknown>>;
}

export const fakeApolloAccount = (key: string): FakeApolloAccount => ({ key, down: false, users: [], delivered: [], bounced: [], unsubscribed: [], calls: [], contacts: [] });

export class FakeTools {
  readonly requests: FakeRequest[] = [];
  apollo: FakeApolloAccount = fakeApolloAccount('apollo-master-key-1234');
  /** More Apollo accounts (Option B), each answering only to its own key. */
  readonly otherApollos: FakeApolloAccount[] = [];
  millionVerifier = {
    key: 'millionverifier-key-9876',
    credits: 5000,
    /** email -> result; anything else is "ok". */
    results: new Map<string, string>(),
  };

  readonly fetch: ToolFetch = async (address, init) => {
    const url = new URL(address);
    const request: FakeRequest = { method: init.method, url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    this.requests.push(request);
    const answer = url.hostname === 'api.apollo.io' ? this.answerApollo(request) : this.answerMillionVerifier(request);
    const headers = new Map(Object.entries(answer.headers ?? {}));
    return { status: answer.status ?? 200, headers: { get: (n: string) => headers.get(n) ?? null }, text: async () => JSON.stringify(answer.body ?? {}) };
  };

  private answerApollo(r: FakeRequest): FakeAnswer {
    const a = [this.apollo, ...this.otherApollos].find((x) => x.key === r.headers['x-api-key']);
    if (!a) return { status: 401, body: { error: 'Invalid API key' } };
    if (a.down) return { status: 503, body: {} };
    const path = r.url.pathname.replace('/api/v1/', '');
    const rate = { 'x-rate-limit-hourly': '600', 'x-hourly-requests-left': '590' };
    const list = (key: string, rows: unknown[]) => ({ headers: rate, body: { [key]: rows, pagination: { page: 1, per_page: 100, total_pages: 1, total_entries: rows.length } } });
    if (path === 'auth/health') return { headers: rate, body: { healthy: true, is_logged_in: true } };
    if (path === 'users/search') return list('users', a.users);
    if (path === 'emailer_messages/search') {
      const filter = r.url.searchParams.get('emailer_message_stats[]') as 'delivered' | 'bounced' | 'unsubscribed';
      return list('emailer_messages', a[filter]);
    }
    if (path === 'phone_calls/search') return list('phone_calls', a.calls);
    if (path === 'contacts/search') return list('contacts', a.contacts);
    return { status: 404, body: {} };
  }

  private answerMillionVerifier(r: FakeRequest): FakeAnswer {
    const m = this.millionVerifier;
    if (r.url.searchParams.get('api') !== m.key) return { body: { error: 'apikey is not valid' } };
    if (r.url.pathname.endsWith('/credits')) return { body: { credits: m.credits } };
    if (m.credits <= 0) return { body: { error: 'Insufficient credits' } };
    m.credits--;
    const email = r.url.searchParams.get('email')!;
    return { body: { email, result: m.results.get(email) ?? 'ok', credits: m.credits, error: '' } };
  }
}

export interface FakeMail {
  uid: number;
  from: string;
  to: string;
  subject: string;
  date: Date;
  messageId: string;
  /** The text of the message. The reader must never ask for it. */
  body?: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const internalDate = (d: Date) =>
  `${String(d.getUTCDate()).padStart(2, '0')}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${d.toISOString().slice(11, 19)} +0000`;

/** A small pretend IMAP server that answers only the read-only commands, and remembers every command it was sent. */
export class FakeMailServer extends MailConnector {
  readonly commands: string[] = [];
  password = 'mailbox-pass-1';
  down = false;
  inbox: FakeMail[] = [];
  sent: FakeMail[] = [];

  async open(): Promise<Duplex> {
    if (this.down) throw new ToolError('unavailable', 'A secure connection to the mail server could not be made');
    const toServer = new PassThrough();
    const toClient = new PassThrough();
    let pending = '';
    let folder: FakeMail[] = [];
    const say = (line: string) => toClient.write(`${line}\r\n`);
    toServer.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      let end: number;
      while ((end = pending.indexOf('\r\n')) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        this.commands.push(line);
        const [tag, ...rest] = line.split(' ');
        const command = rest.join(' ');
        if (command.startsWith('LOGIN ')) {
          say(command.endsWith(`"${this.password}"`) ? `${tag} OK logged in` : `${tag} NO bad login`);
        } else if (command.startsWith('LIST ')) {
          say('* LIST (\\HasNoChildren) "." "INBOX"');
          say('* LIST (\\HasNoChildren \\Sent) "." "INBOX.Sent"');
          say(`${tag} OK`);
        } else if (command.startsWith('EXAMINE ')) {
          folder = command.includes('Sent') ? this.sent : this.inbox;
          say('* OK [UIDVALIDITY 7] ok');
          say(`${tag} OK [READ-ONLY]`);
        } else if (command.startsWith('UID SEARCH ')) {
          const after = /UID SEARCH UID (\d+):\*/.exec(command);
          const uids = folder.map((m) => m.uid).filter((u) => !after || u >= Number(after[1]));
          say(`* SEARCH ${uids.join(' ')}`.trim());
          say(`${tag} OK`);
        } else if (command.startsWith('UID FETCH ')) {
          const wanted = command.split(' ')[2].split(',').map(Number);
          for (const [i, m] of folder.entries()) {
            if (!wanted.includes(m.uid)) continue;
            const header = `From: ${m.from}\r\nTo: ${m.to}\r\nDate: ${m.date.toUTCString()}\r\nSubject: ${m.subject}\r\nMessage-ID: ${m.messageId}\r\n\r\n`;
            toClient.write(`* ${i + 1} FETCH (UID ${m.uid} INTERNALDATE "${internalDate(m.date)}" BODY[HEADER.FIELDS (FROM TO DATE SUBJECT MESSAGE-ID)] {${Buffer.byteLength(header)}}\r\n${header})\r\n`);
          }
          say(`${tag} OK`);
        } else if (command.startsWith('LOGOUT')) {
          say('* BYE');
          say(`${tag} OK`);
        } else {
          say(`${tag} BAD not supported`);
        }
      }
    });
    const client = Duplex.from({ readable: toClient, writable: toServer });
    process.nextTick(() => say('* OK pretend mail server ready'));
    return client;
  }
}
