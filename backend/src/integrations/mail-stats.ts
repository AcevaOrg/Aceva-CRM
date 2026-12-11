import type { MailDomainView } from '@aceva/contracts';
import { addDays, companyDayRange } from '../common/pakistan-time';
import type { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { bounceRatePct, overBounceLimit } from './rules/health-rules';
import { domainOfAddress } from './rules/mail-rules';

export interface MailCounts {
  sentToday: number;
  repliesToday: number;
  bouncesToday: number;
  sentWeek: number;
  bouncesWeek: number;
}

export const NO_MAIL: MailCounts = { sentToday: 0, repliesToday: 0, bouncesToday: 0, sentWeek: 0, bouncesWeek: 0 };

/**
 * Sent, replies and bounces per sending mailbox, today and over the last 7 days (Pakistan days). An email both tools saw
 * counts once; it counts whether Apollo or the mailbox reported it.
 */
export async function mailboxCounts(db: PrismaService | Prisma.TransactionClient, today: string): Promise<Map<string, MailCounts>> {
  const day = companyDayRange(today).start; // company days: 2:00 AM to 2:00 AM
  const week = companyDayRange(addDays(today, -6)).start;
  const rows = await db.$queryRaw<Array<{ address: string; sent_today: number; replies_today: number; bounces_today: number; sent_week: number; bounces_week: number }>>`
    SELECT mailbox_address AS address,
           count(*) FILTER (WHERE kind = 'email_sent' AND occurred_at >= ${day})::int AS sent_today,
           count(*) FILTER (WHERE kind = 'reply' AND occurred_at >= ${day})::int AS replies_today,
           count(*) FILTER (WHERE kind = 'bounce' AND occurred_at >= ${day})::int AS bounces_today,
           count(*) FILTER (WHERE kind = 'email_sent')::int AS sent_week,
           count(*) FILTER (WHERE kind = 'bounce')::int AS bounces_week
      FROM integration_items
     WHERE mailbox_address IS NOT NULL AND duplicate_of_id IS NULL AND kind IN ('email_sent', 'reply', 'bounce') AND occurred_at >= ${week}
     GROUP BY mailbox_address`;
  return new Map(rows.map((r) => [r.address, { sentToday: r.sent_today, repliesToday: r.replies_today, bouncesToday: r.bounces_today, sentWeek: r.sent_week, bouncesWeek: r.bounces_week }]));
}

/** The same per domain (the domain's reputation is what a high bounce rate damages). */
export function domainViews(counts: ReadonlyMap<string, MailCounts>, limitPct: number): MailDomainView[] {
  const domains = new Map<string, MailCounts & { mailboxes: number }>();
  for (const [address, c] of counts) {
    const domain = domainOfAddress(address);
    const d = domains.get(domain) ?? { ...NO_MAIL, mailboxes: 0 };
    domains.set(domain, {
      mailboxes: d.mailboxes + 1,
      sentToday: d.sentToday + c.sentToday,
      repliesToday: d.repliesToday + c.repliesToday,
      bouncesToday: d.bouncesToday + c.bouncesToday,
      sentWeek: d.sentWeek + c.sentWeek,
      bouncesWeek: d.bouncesWeek + c.bouncesWeek,
    });
  }
  return [...domains.entries()]
    .map(([domain, d]) => ({
      domain,
      mailboxes: d.mailboxes,
      sentToday: d.sentToday,
      bouncesToday: d.bouncesToday,
      sentWeek: d.sentWeek,
      bouncesWeek: d.bouncesWeek,
      bounceRateTodayPct: bounceRatePct(d.sentToday, d.bouncesToday),
      bounceRateWeekPct: bounceRatePct(d.sentWeek, d.bouncesWeek),
      overLimit: overBounceLimit(d.sentToday, d.bouncesToday, limitPct),
    }))
    .sort((a, b) => a.domain.localeCompare(b.domain));
}
