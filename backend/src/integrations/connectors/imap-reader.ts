import type { Duplex } from 'node:stream';
import type { MailFolder, MailHeader } from '../rules/mail-rules';
import { ToolError } from './tool-error';

/**
 * A very small READ-ONLY IMAP reader (plan section 21: "A read-only mailbox login (IMAP). The system reads only the
 * sender, receiver, date and subject, never the message text"). It is read-only by construction: the only commands it
 * can send are LOGIN, LIST, EXAMINE (the read-only way to open a folder), UID SEARCH, UID FETCH of five header fields
 * with BODY.PEEK (which does not even mark a message as read) and LOGOUT. It has no way to ask for a message body.
 */

const FIELDS = 'FROM TO DATE SUBJECT MESSAGE-ID';
const FETCH_BATCH = 100;
const TIMEOUT_MS = 30_000;
const MAX_LITERAL = 64 * 1024;
const MAX_LINE = 1024 * 1024;
/** The most that may wait to be read: far more than a batch of headers needs. */
const MAX_BUFFER = 4 * 1024 * 1024;
/** The most answers to one command (a batch is 100 messages; a folder list is short). */
const MAX_ANSWERS = 5000;
/** The longest one mailbox session may take, however slowly the server dribbles its answers. */
export const MAILBOX_DEADLINE_MS = 3 * 60_000;
/** The most of each header that is kept. */
const HEADER_LIMITS = { address: 2000, subject: 1000, messageId: 500 } as const;

export interface ImapResponse {
  /** The response with each literal replaced by "{0}", "{1}"... */
  line: string;
  literals: Buffer[];
}

export interface FolderState {
  uidValidity: number;
  lastUid: number;
}

export type MailboxSyncState = Partial<Record<MailFolder, FolderState>>;

export interface MailboxRead {
  headers: MailHeader[];
  state: MailboxSyncState;
  folders: Partial<Record<MailFolder, string>>;
}

class Lines {
  private buffer = Buffer.alloc(0);
  private waiting: (() => void) | null = null;
  private ended = false;
  private failure: ToolError | null = null;

  constructor(private readonly stream: Duplex) {
    stream.on('data', (chunk: Buffer) => {
      if (this.failure) return;
      if (this.buffer.length + chunk.length > MAX_BUFFER) {
        this.abort(new ToolError('bad_response', 'The mail server sent far more than was asked for'));
        return;
      }
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.waiting?.();
    });
    const end = () => {
      this.ended = true;
      this.waiting?.();
    };
    stream.on('end', end);
    stream.on('close', end);
    stream.on('error', end);
  }

  /** Gives up on the connection: every read from now on fails with this reason. */
  abort(reason: ToolError): void {
    this.failure = reason;
    this.buffer = Buffer.alloc(0);
    this.ended = true;
    this.stream.destroy();
    this.waiting?.();
  }

  async line(): Promise<string> {
    for (;;) {
      if (this.failure) throw this.failure;
      const at = this.buffer.indexOf('\r\n');
      if (at >= 0) {
        const out = this.buffer.subarray(0, at).toString('utf8');
        this.buffer = this.buffer.subarray(at + 2);
        return out;
      }
      if (this.buffer.length > MAX_LINE) throw new ToolError('bad_response', 'The mail server sent an answer that is too long');
      await this.more();
    }
  }

  async exactly(bytes: number): Promise<Buffer> {
    while (this.buffer.length < bytes) await this.more();
    if (this.failure) throw this.failure;
    const out = Buffer.from(this.buffer.subarray(0, bytes));
    this.buffer = this.buffer.subarray(bytes);
    return out;
  }

  private async more(): Promise<void> {
    if (this.failure) throw this.failure;
    if (this.ended) throw new ToolError('unavailable', 'The mail server closed the connection');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        reject(new ToolError('unavailable', 'The mail server did not answer'));
      }, TIMEOUT_MS);
      this.waiting = () => {
        clearTimeout(timer);
        this.waiting = null;
        resolve();
      };
    });
  }
}

/** A string as IMAP quotes it. Only printable ASCII can be quoted; anything else is sent as a literal. */
const quotable = (s: string) => /^[\x20-\x7e]*$/.test(s);
const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 7-Dec-2026, as UID SEARCH SINCE wants it. */
export const imapDate = (d: Date) => `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;

/** "07-Dec-2026 09:15:00 +0500" (INTERNALDATE: when the server received or stored the message). */
export function parseInternalDate(value: string): Date | null {
  const m = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})\s*$/.exec(value);
  if (!m) return null;
  const month = MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase());
  if (month < 0) return null;
  const offset = (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
  return new Date(Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])) - offset * 60_000);
}

/** The header block of a FETCH answer as a map (folded lines joined; the first of repeated fields wins). */
export function parseHeaderBlock(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of block.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!(name in out)) out[name] = line.slice(colon + 1).trim();
  }
  return out;
}

export class ImapReader {
  private readonly lines: Lines;
  private tag = 0;
  private readonly deadline: NodeJS.Timeout;

  private constructor(
    private readonly stream: Duplex,
    deadlineMs: number,
  ) {
    this.lines = new Lines(stream);
    this.deadline = setTimeout(() => this.lines.abort(new ToolError('unavailable', 'The mail server was too slow')), deadlineMs);
    this.deadline.unref();
  }

  /** Wraps an open (TLS) connection and reads the greeting. */
  static async over(stream: Duplex, deadlineMs = MAILBOX_DEADLINE_MS): Promise<ImapReader> {
    const reader = new ImapReader(stream, deadlineMs);
    const greeting = await reader.lines.line();
    if (!/^\* (OK|PREAUTH)\b/i.test(greeting)) throw new ToolError('unavailable', 'The mail server did not greet the connection');
    return reader;
  }

  async login(user: string, password: string): Promise<void> {
    if (/[\r\n\0]/.test(user + password)) throw new ToolError('bad_login', 'The mailbox login has characters a mail server cannot take');
    await this.command('LOGIN', [user, password], 'bad_login', 'The mail server did not accept the mailbox login');
  }

  /** The names of the inbox and of the folder sent mail is kept in. */
  async folders(): Promise<Partial<Record<MailFolder, string>>> {
    const answers = await this.command('LIST "" "*"', [], 'bad_response', 'The mail server would not list the folders');
    const found: Array<{ flags: string; name: string }> = [];
    for (const a of answers) {
      const m = /^\* LIST \(([^)]*)\) (?:"(?:[^"\\]|\\.)*"|NIL) (.+)$/i.exec(a.line);
      if (!m) continue;
      let name = m[2].trim();
      const literal = /^\{(\d+)\}$/.exec(name);
      if (literal) name = a.literals[Number(literal[1])].toString('utf8');
      else if (name.startsWith('"')) name = name.slice(1, -1).replace(/\\(.)/g, '$1');
      found.push({ flags: m[1].toLowerCase(), name });
    }
    const sent = found.find((f) => f.flags.includes('\\sent')) ?? found.find((f) => /^(inbox[./])?sent( items| messages| mail)?$/i.test(f.name));
    return { inbox: 'INBOX', ...(sent ? { sent: sent.name } : {}) };
  }

  /** Opens a folder READ-ONLY (EXAMINE) and returns its UID validity. */
  async examine(folder: string): Promise<number> {
    if (/[\r\n\0]/.test(folder)) throw new ToolError('bad_response', 'The mail server named a folder Aceva cannot open');
    const answers = await this.command('EXAMINE', [folder], 'bad_response', 'The mail server would not open a folder');
    for (const a of answers) {
      const m = /\[UIDVALIDITY (\d+)\]/i.exec(a.line);
      if (m) return Number(m[1]);
    }
    throw new ToolError('bad_response', 'The mail server did not number the folder');
  }

  /** The UIDs that arrived since a day, or after a UID already read. */
  async search(criteria: { since: Date } | { afterUid: number }): Promise<number[]> {
    const query = 'since' in criteria ? `SINCE ${imapDate(criteria.since)}` : `UID ${criteria.afterUid + 1}:*`;
    const answers = await this.command(`UID SEARCH ${query}`, [], 'bad_response', 'The mail server would not search a folder');
    const uids = answers.flatMap((a) => (/^\* SEARCH\b/i.test(a.line) ? a.line.slice(8).trim().split(/\s+/).map(Number) : []));
    const wanted = uids.filter((u) => Number.isInteger(u) && u > 0 && (!('afterUid' in criteria) || u > criteria.afterUid));
    return [...new Set(wanted)].sort((a, b) => a - b);
  }

  /** Five header fields of each message, without marking anything as read. */
  async headers(folder: MailFolder, uids: number[]): Promise<MailHeader[]> {
    const out: MailHeader[] = [];
    for (let i = 0; i < uids.length; i += FETCH_BATCH) {
      const batch = uids.slice(i, i + FETCH_BATCH);
      const answers = await this.command(`UID FETCH ${batch.join(',')} (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (${FIELDS})])`, [], 'bad_response', 'The mail server would not give the message headers');
      for (const a of answers) {
        if (!/^\* \d+ FETCH /i.test(a.line)) continue;
        const uid = Number(/\bUID (\d+)/i.exec(a.line)?.[1]);
        const received = parseInternalDate(/INTERNALDATE "([^"]*)"/i.exec(a.line)?.[1] ?? '');
        if (!uid || !received || !a.literals.length) continue;
        const h = parseHeaderBlock(a.literals[0].toString('utf8'));
        out.push({
          folder,
          uid,
          messageId: h['message-id']?.slice(0, HEADER_LIMITS.messageId) || null,
          from: (h.from ?? '').slice(0, HEADER_LIMITS.address),
          to: (h.to ?? '').slice(0, HEADER_LIMITS.address),
          subject: (h.subject ?? '').slice(0, HEADER_LIMITS.subject),
          date: received,
        });
      }
    }
    return out;
  }

  async logout(): Promise<void> {
    try {
      await this.command('LOGOUT', [], 'unavailable', 'The mail server did not log out');
    } catch {
      // closing the connection ends the session anyway
    }
    this.close();
  }

  close(): void {
    clearTimeout(this.deadline);
    this.stream.destroy();
  }

  /** Sends one command; `values` are appended as quoted strings, or as literals when they cannot be quoted. */
  private async command(text: string, values: string[], failure: ToolError['code'], failureMessage: string): Promise<ImapResponse[]> {
    const tag = `A${String(++this.tag).padStart(4, '0')}`;
    let pending = `${tag} ${text}`;
    const answers: ImapResponse[] = [];
    for (const value of values) {
      if (quotable(value)) {
        pending += ` ${quote(value)}`;
        continue;
      }
      const bytes = Buffer.from(value, 'utf8');
      this.stream.write(`${pending} {${bytes.length}}\r\n`);
      for (let seen = 0; ; seen++) {
        if (seen > MAX_ANSWERS) throw new ToolError('bad_response', 'The mail server sent far more than was asked for');
        const line = await this.lines.line();
        if (line.startsWith('+')) break;
        if (line.startsWith(`${tag} `)) throw new ToolError(failure, failureMessage);
      }
      this.stream.write(bytes);
      pending = '';
    }
    this.stream.write(`${pending}\r\n`);
    for (;;) {
      const response = await this.response();
      if (response.line.startsWith(`${tag} `)) {
        if (!/^\S+ OK\b/i.test(response.line)) throw new ToolError(failure, failureMessage);
        return answers;
      }
      answers.push(response);
      if (answers.length > MAX_ANSWERS) throw new ToolError('bad_response', 'The mail server sent far more than was asked for');
    }
  }

  /** One response line, reading any literals ("{123}" then 123 bytes) it contains. */
  private async response(): Promise<ImapResponse> {
    const literals: Buffer[] = [];
    let line = '';
    for (;;) {
      const part = await this.lines.line();
      const m = /\{(\d+)\}$/.exec(part);
      if (!m) return { line: line + part, literals };
      const size = Number(m[1]);
      if (size > MAX_LITERAL || literals.length > 3) throw new ToolError('bad_response', 'The mail server sent more than the headers asked for');
      line += `${part.slice(0, m.index)}{${literals.length}}`;
      literals.push(await this.lines.exactly(size));
    }
  }
}

/** At most this many messages of a folder in one sync; the next sync carries on after the last one read. */
export const MAILBOX_SYNC_LIMIT = 1000;

/**
 * The new messages of a mailbox's inbox and sent folder since the last read. On the first read (or when the server
 * renumbered a folder) it starts at `since`; nothing older is ever read.
 */
export async function readMailbox(reader: ImapReader, previous: MailboxSyncState, since: Date): Promise<MailboxRead> {
  const folders = await reader.folders();
  const headers: MailHeader[] = [];
  const state: MailboxSyncState = {};
  for (const folder of ['inbox', 'sent'] as const) {
    const name = folders[folder];
    if (!name) continue;
    const uidValidity = await reader.examine(name);
    const before = previous[folder];
    const known = before && before.uidValidity === uidValidity ? before : null;
    // SINCE is a whole day in the server's own time zone: ask one day early and filter by the exact time.
    const found = await reader.search(known && known.lastUid > 0 ? { afterUid: known.lastUid } : { since: new Date(since.getTime() - 24 * 3_600_000) });
    const uids = found.slice(0, MAILBOX_SYNC_LIMIT);
    const read = await reader.headers(folder, uids);
    headers.push(...read.filter((h) => h.date.getTime() >= since.getTime()));
    state[folder] = { uidValidity, lastUid: uids.length ? uids[uids.length - 1] : (known?.lastUid ?? 0) };
  }
  return { headers, state, folders };
}
