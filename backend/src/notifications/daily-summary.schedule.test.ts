import { describe, expect, it } from 'vitest';
import { pkInstant } from '../common/pakistan-time';
import { SUMMARY_CATCH_UP_MS, summaryJobsToEnsure } from './daily-summary.schedule';

const at = (day: string, hhmm: string) => pkInstant(day, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)));

describe('summaryJobsToEnsure', () => {
  it('on a weekday before 08:30 it makes today\'s job and no other (today is the next weekday summary)', () => {
    const plans = summaryJobsToEnsure(at('2026-11-24', '07:00')); // Tuesday
    expect(plans.map((p) => p.day)).toEqual(['2026-11-24']);
    expect(plans[0].key).toBe('notifications.daily_summary:2026-11-24');
    expect(plans[0].runAt.getTime()).toBe(at('2026-11-24', '08:30').getTime());
  });

  it('on a weekday after 08:30 it catches up today within six hours and also arms the next weekday', () => {
    const plans = summaryJobsToEnsure(at('2026-11-24', '09:15'));
    expect(plans.map((p) => p.day)).toEqual(['2026-11-24', '2026-11-25']);
  });

  it('later than six hours after 08:30 today is not made up for: only the next weekday is armed', () => {
    const late = new Date(at('2026-11-24', '08:30').getTime() + SUMMARY_CATCH_UP_MS + 60_000);
    expect(summaryJobsToEnsure(late).map((p) => p.day)).toEqual(['2026-11-25']);
  });

  it('on a Friday evening the next job is Monday; Saturday and Sunday arm Monday only', () => {
    expect(summaryJobsToEnsure(at('2026-11-27', '20:00')).map((p) => p.day)).toEqual(['2026-11-30']); // Friday
    expect(summaryJobsToEnsure(at('2026-11-28', '10:00')).map((p) => p.day)).toEqual(['2026-11-30']); // Saturday
    expect(summaryJobsToEnsure(at('2026-11-29', '10:00')).map((p) => p.day)).toEqual(['2026-11-30']); // Sunday
  });

  it('the day is the Pakistan day: 23:30 UTC on Tuesday is already Wednesday in Pakistan', () => {
    const plans = summaryJobsToEnsure(new Date('2026-11-24T23:30:00.000Z'));
    expect(plans.map((p) => p.day)).toEqual(['2026-11-25']);
  });
});
