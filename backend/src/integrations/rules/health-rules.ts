/** Module 16: bounce rates and how fast MillionVerifier credits are used. Pure: no database, no network. */

/** Bounces as a share of the emails sent, to one decimal; null when nothing was sent. */
export function bounceRatePct(sent: number, bounces: number): number | null {
  return sent > 0 ? Math.round((bounces / sent) * 1000) / 10 : null;
}

/** "A mailbox or domain bounces more than 3% of the day's emails." Compared exactly, not on the rounded figure. */
export function overBounceLimit(sent: number, bounces: number, limitPct: number): boolean {
  return sent > 0 && bounces * 100 > limitPct * sent;
}

export interface CreditReading {
  at: Date;
  creditsLeft: number;
}

const DAY = 24 * 3_600_000;
/** The burn rate looks at this many days. */
export const CREDIT_BURN_DAYS = 14;

/**
 * Credits used per day over the last two weeks of readings. A top-up (the balance going up) is not "negative use". With
 * less than a day of readings the rate counts as one day's, and with fewer than two readings it is unknown (null).
 */
export function creditsUsedPerDay(readings: readonly CreditReading[], now: Date): number | null {
  const recent = readings.filter((r) => now.getTime() - r.at.getTime() <= CREDIT_BURN_DAYS * DAY).sort((a, b) => a.at.getTime() - b.at.getTime());
  if (recent.length < 2) return null;
  let used = 0;
  for (let i = 1; i < recent.length; i++) used += Math.max(0, recent[i - 1].creditsLeft - recent[i].creditsLeft);
  const days = Math.max(1, (recent[recent.length - 1].at.getTime() - recent[0].at.getTime()) / DAY);
  return Math.round(used / days);
}

/** "About 9 days left at this rate"; null when the rate is unknown or nothing is being used. */
export function creditRunwayDays(creditsLeft: number | null, usedPerDay: number | null): number | null {
  return creditsLeft === null || !usedPerDay ? null : Math.floor(creditsLeft / usedPerDay);
}
