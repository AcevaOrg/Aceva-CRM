import type { IntegrationItemKind, IntegrationTool } from '@aceva/contracts';
import { isMailTool } from './tool-names';

/** Module 16: who an item belongs to, and when two tools saw the same email. Pure: no database, no network. */

export interface LinkPeriod {
  employeeId: string;
  linkedAt: Date;
  closedAt: Date | null;
}

/**
 * Who held a tool user when something happened. A seat that was given on keeps its history: an item from before a link
 * was closed belongs to the person who held it then (also when it arrives late, for example after an outage). Anything
 * newer belongs to the current holder; with none, it waits.
 */
export function holderAt(links: readonly LinkPeriod[], at: Date): string | null {
  const then = links
    .filter((l) => l.closedAt !== null && at.getTime() < l.closedAt.getTime())
    .sort((a, b) => a.closedAt!.getTime() - b.closedAt!.getTime())[0];
  if (then) return then.employeeId;
  return links.find((l) => l.closedAt === null)?.employeeId ?? null;
}

export interface SameEmailFacts {
  tool: IntegrationTool;
  kind: IntegrationItemKind;
  occurredAt: Date;
  mailboxAddress: string | null;
  contactEmail: string | null;
}

export interface DuplicateCandidate extends SameEmailFacts {
  id: string;
}

const MINUTE = 60_000;
/**
 * How far apart the two tools' times may be for it to be the same email. A sent email has the same send time in both; a
 * reply or a bounce can be seen later (Apollo gives no reply time, so Aceva uses the time it first saw the reply).
 */
export const SAME_EMAIL_WINDOW_MS: Partial<Record<IntegrationItemKind, number>> = {
  email_sent: 15 * MINUTE,
  reply: 72 * 60 * MINUTE,
  bounce: 72 * 60 * MINUTE,
};

/**
 * "Nothing is counted twice": an email sent through Apollo from an outreach mailbox is seen by both, and an email can be
 * seen through two Apollo accounts. Every Apollo account and the mailboxes are one group; of the items of the group's
 * other connections not yet matched, the nearest one in time with the same kind, the same sending mailbox and the same other side is
 * the same email. (A mailbox bounce notice names no recipient, so for a bounce one side may be unknown.)
 */
export function pickSameEmail(item: SameEmailFacts, candidates: readonly DuplicateCandidate[]): string | null {
  const window = SAME_EMAIL_WINDOW_MS[item.kind];
  if (window === undefined || !isMailTool(item.tool) || !item.mailboxAddress) return null;
  let best: { id: string; gap: number } | null = null;
  for (const c of candidates) {
    if (c.tool === item.tool || !isMailTool(c.tool) || c.kind !== item.kind || c.mailboxAddress !== item.mailboxAddress) continue;
    const bothKnown = item.contactEmail !== null && c.contactEmail !== null;
    if (bothKnown && item.contactEmail !== c.contactEmail) continue;
    if (!bothKnown && item.kind !== 'bounce') continue;
    const gap = Math.abs(c.occurredAt.getTime() - item.occurredAt.getTime());
    if (gap > window) continue;
    if (!best || gap < best.gap) best = { id: c.id, gap };
  }
  return best?.id ?? null;
}
