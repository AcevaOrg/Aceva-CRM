/**
 * When the daily summary jobs are made (Module 12). Pure, no Nest and no database.
 *
 * One job per Pakistan weekday, run at 08:30 (`summaryRunAt`), keyed `notifications.daily_summary:<day>` so it exists once however many
 * servers try to create it. On start-up and every hour the service makes sure two exist:
 *  - today's, when today is a weekday and the 08:30 moment is not more than six hours past (catching up after downtime, but never
 *    sending a "morning" summary in the evening of a day the server was down all day);
 *  - the next weekday's.
 */
import { pkDate } from '../common/pakistan-time';
import { nextSummaryAt, summaryDue, summaryJobKey, summaryRunAt } from './rules/daily-digest';

/** A missed 08:30 is still caught up for this long. */
export const SUMMARY_CATCH_UP_MS = 6 * 3_600_000;

export interface SummaryJobPlan {
  day: string;
  key: string;
  runAt: Date;
}

/** The jobs that should exist at `now` (today's when it can still be caught up, then the next weekday's). */
export function summaryJobsToEnsure(now: Date): SummaryJobPlan[] {
  const days: string[] = [];
  const today = pkDate(now);
  if (summaryDue(today) && now.getTime() - summaryRunAt(today).getTime() <= SUMMARY_CATCH_UP_MS) days.push(today);
  const next = pkDate(nextSummaryAt(now));
  if (!days.includes(next)) days.push(next);
  return days.map((day) => ({ day, key: summaryJobKey(day), runAt: summaryRunAt(day) }));
}
