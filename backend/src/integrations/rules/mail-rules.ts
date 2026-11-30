/**
 * Module 16: what an outreach mailbox's headers mean. "The system reads only the sender, receiver, date and subject,
 * never the message text." The subject is looked at here (is it a reply, a bounce notice, an automatic answer?) and is
 * never stored. Pure: no database, no network.
 */

export type MailFolder = 'inbox' | 'sent';

export interface MailHeader {
  folder: MailFolder;
  uid: number;
  messageId: string | null;
  from: string;
  to: string;
  subject: string;
  date: Date;
}

export interface MailMeaning {
  kind: 'email_sent' | 'reply' | 'bounce';
  /** The other side (null for a bounce notice, which comes from the mail system). */
  contactEmail: string | null;
  /** Count it only when the sender is one of Aceva's leads (an inbound email that does not say it is a reply). */
  onlyIfLead: boolean;
}

/** The addresses in a From or To header, lower-case, in order, without repeats. */
export function parseAddresses(header: string): string[] {
  const out: string[] = [];
  // Quoted display names are removed first: they may contain commas, angle brackets or an "@".
  const clean = header.slice(0, MAX_ADDRESS_HEADER).replace(/"(?:[^"\\]|\\.)*"/g, ' ');
  for (const part of clean.split(/[,;]/)) {
    const angled = /<([^<>]*)>/.exec(part)?.[1];
    const match = /[^\s<>()"',;:]+@[^\s<>()"',;:@]+\.[^\s<>()"',;:@]+/.exec(angled ?? part);
    if (!match) continue;
    const address = match[0].toLowerCase();
    if (!out.includes(address)) out.push(address);
  }
  return out;
}

/** Decodes RFC 2047 words ("=?utf-8?B?...?="), enough to read how a subject starts. */
export function decodeHeaderWords(value: string): string {
  return value
    .replace(/(\?=)\s+(=\?)/g, '$1$2')
    .replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (whole, charset: string, encoding: string, text: string) => {
      try {
        const bytes =
          encoding.toLowerCase() === 'b'
            ? Buffer.from(text, 'base64')
            : Buffer.from(
                text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))),
                'latin1',
              );
        return new TextDecoder(charset.split('*')[0].toLowerCase()).decode(bytes);
      } catch {
        return whole;
      }
    });
}

const BOUNCE_SENDERS = /^(mailer-daemon|postmaster|mail-daemon)@/;
const BOUNCE_SUBJECTS = /(undeliver(ed|able)|delivery status notification \(failure\)|delivery (has )?failed|failure notice|returned mail|mail delivery (failed|subsystem)|message not delivered|delivery incomplete)/i;
const DELAY_SUBJECTS = /(delay|warning: could not send|still being retried)/i;
const AUTO_SUBJECTS = /^\s*(automatic reply|auto(matic)?[- ]?(reply|response)|out of (the )?office|autoreply|abwesenheitsnotiz)|\bout of office\b/i;
const REPLY_SUBJECTS = /^\s*(re|aw|sv|antw)\s*(\[\d+\])?\s*:/i;
const AUTO_SENDERS = /^(no-?reply|do-?not-?reply|notifications?|newsletter|dmarc[a-z._-]*)@/;

export const domainOfAddress = (address: string): string => address.slice(address.lastIndexOf('@') + 1);

/** A header is written by whoever sent the message: only this much of one is ever looked at. */
const MAX_ADDRESS_HEADER = 2000;
const MAX_SUBJECT = 1000;

/**
 * What one message in an outreach mailbox counts as, or null when it is not sales work: mail between colleagues on the
 * same domain, automatic answers, delivery-delay notices (not a bounce yet), newsletters and no-reply senders.
 */
export function readMailHeader(mail: MailHeader, mailboxAddress: string): MailMeaning | null {
  const own = mailboxAddress.toLowerCase();
  const ownDomain = domainOfAddress(own);
  const subject = decodeHeaderWords(mail.subject.slice(0, MAX_SUBJECT));
  const outside = (a: string) => domainOfAddress(a) !== ownDomain;

  if (mail.folder === 'sent') {
    if (AUTO_SUBJECTS.test(subject)) return null;
    // Sent by this company (the mailbox or an alias on its domain), not something copied into the folder.
    const writer = parseAddresses(mail.from)[0];
    if (!writer || outside(writer)) return null;
    const contact = parseAddresses(mail.to).find(outside);
    return contact ? { kind: 'email_sent', contactEmail: contact, onlyIfLead: false } : null;
  }

  const sender = parseAddresses(mail.from)[0];
  if (!sender) return null;
  // Only the mail system reports a failed delivery: anybody can write "Undeliverable" in a subject.
  if (BOUNCE_SENDERS.test(sender)) {
    if (DELAY_SUBJECTS.test(subject)) return null;
    // A mail system also sends other notices: only one that says delivery failed is a bounce.
    return BOUNCE_SUBJECTS.test(subject) ? { kind: 'bounce', contactEmail: null, onlyIfLead: false } : null;
  }
  if (!outside(sender) || AUTO_SENDERS.test(sender) || AUTO_SUBJECTS.test(subject)) return null;
  return { kind: 'reply', contactEmail: sender, onlyIfLead: !REPLY_SUBJECTS.test(subject) };
}
