import { afterEach, describe, expect, it, vi } from 'vitest';
import { Clock } from '../common/clock';
import { setCompanyDayFrom } from '../common/pakistan-time';
import { dayRange, monthRange } from './sales-metrics.service';
import { SalesDailyReportService } from './sales-daily-report.service';
import { ScorecardMonthly } from '../performance/scorecard-monthly.service';
import { ActivitySummaryService } from '../activity/activity-summary.service';
import { monthWindow, scorecardRunAt } from '../performance/rules/perf-month';

const at = (iso: string) => new Date(iso);
class FixedClock extends Clock {
  constructor(private t: Date) {
    super();
  }
  now() {
    return this.t;
  }
}

afterEach(() => setCompanyDayFrom(null));

describe('slice 4: sales dayRange / monthRange', () => {
  it('dayRange is 02:00 to 02:00', () => {
    const r = dayRange('2026-12-15');
    expect(r.gte).toEqual(at('2026-12-15T02:00:00+05:00'));
    expect(r.lt).toEqual(at('2026-12-16T02:00:00+05:00'));
  });
  it('monthRange is 02:00 on the 1st to 02:00 on the 1st of next month', () => {
    const r = monthRange('2026-12');
    expect(r.gte).toEqual(at('2026-12-01T02:00:00+05:00'));
    expect(r.lt).toEqual(at('2027-01-01T02:00:00+05:00'));
  });
  it('with FROM set, the FROM day is 26 hours and earlier days are midnight', () => {
    setCompanyDayFrom('2026-12-12');
    expect(dayRange('2026-12-11').lt).toEqual(at('2026-12-12T00:00:00+05:00'));
    expect(dayRange('2026-12-12').lt).toEqual(at('2026-12-13T02:00:00+05:00'));
    expect(monthRange('2026-12').gte).toEqual(at('2026-12-01T00:00:00+05:00'));
  });
});

describe('slice 5: daily sales report runNight', () => {
  function make(now: Date, workingDay = true) {
    const built: string[] = [];
    const svc = new SalesDailyReportService(
      {} as never, {} as never, {} as never, {} as never, {} as never,
      { isWorkingDay: async () => workingDay } as never,
      {} as never,
      { register: vi.fn() } as never,
      new FixedClock(now),
      {} as never,
    );
    vi.spyOn(svc, 'buildDay').mockImplementation(async (day: string) => {
      built.push(day);
      return 1;
    });
    return { svc, built };
  }

  it('at 02:30 on the 13th, yesterday (12th, ended 02:00) is built', async () => {
    const { svc, built } = make(at('2026-12-13T02:30:00+05:00'));
    await svc.runNight('2026-12-13');
    expect(built).toContain('2026-12-12');
    expect(built).not.toContain('2026-12-13');
  });

  it('at 00:30 on the 13th (old run time), the 12th is still running and is skipped', async () => {
    const { svc, built } = make(at('2026-12-13T00:30:00+05:00'));
    await svc.runNight('2026-12-13');
    expect(built).not.toContain('2026-12-12');
    expect(built).toContain('2026-12-11');
  });

  it('a day ending exactly now is built; one millisecond earlier is not', async () => {
    const a = make(at('2026-12-13T02:00:00+05:00'));
    await a.svc.runNight('2026-12-13');
    expect(a.built).toContain('2026-12-12');
    const b = make(new Date(at('2026-12-13T02:00:00+05:00').getTime() - 1));
    await b.svc.runNight('2026-12-13');
    expect(b.built).not.toContain('2026-12-12');
  });

  it('skips non-working days and catches up 7 days back, oldest first', async () => {
    const off = make(at('2026-12-13T02:30:00+05:00'), false);
    await off.svc.runNight('2026-12-13');
    expect(off.built).toEqual([]);
    const on = make(at('2026-12-13T02:30:00+05:00'));
    await on.svc.runNight('2026-12-13');
    expect(on.built).toEqual(['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
  });

  it('scheduleFor arms the job at 02:30 Pakistan time', async () => {
    const schedule = vi.fn();
    const svc = new SalesDailyReportService(
      { scheduledJob: { findUnique: async () => null } } as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
      { register: vi.fn(), schedule } as never, new FixedClock(new Date()), {} as never,
    );
    await svc.scheduleFor('2026-12-13');
    expect(schedule.mock.calls[0][2]).toEqual(at('2026-12-13T02:30:00+05:00'));
  });
});

describe('slice 6: activity summary schedule (02:15 after the day ends)', () => {
  it('ensureScheduled arms each finished company day 15 minutes after its 02:00 end', async () => {
    const calls: Array<{ key: string; runAt: Date }> = [];
    const jobs = { register: vi.fn(), scheduleOnce: async (_t: string, key: string, runAt: Date) => (calls.push({ key, runAt }), true) };
    const svc = new ActivitySummaryService({} as never, jobs as never, {} as never, new FixedClock(at('2026-12-13T01:30:00+05:00')), {} as never, {} as never);
    await svc.ensureScheduled();
    expect(calls.length).toBe(7);
    // 01:30 on the 13th is still company day 12; the last finished day is the 11th, run at 02:15 on the 12th
    const runs = calls.map((c) => c.runAt.getTime());
    expect(runs).toContain(at('2026-12-12T02:15:00+05:00').getTime());
    expect(runs).not.toContain(at('2026-12-13T02:15:00+05:00').getTime());
    for (const c of calls) expect(new Date(c.runAt.getTime() + 5 * 3_600_000).toISOString().slice(11, 16)).toBe('02:15');
  });
});

describe('slice 9: monthly scorecard', () => {
  it('is due at 02:10 on the 1st of the next month', () => {
    expect(scorecardRunAt('2026-12')).toEqual(at('2027-01-01T02:10:00+05:00'));
  });

  function handler(now: Date) {
    let fn: (p: Record<string, unknown>) => Promise<void> = async () => {};
    const jobs = { register: (_t: string, h: typeof fn) => (fn = h) };
    const svc = new ScorecardMonthly({} as never, jobs as never, new FixedClock(now), {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const run = vi.spyOn(svc, 'run').mockResolvedValue(undefined as never);
    svc.onModuleInit();
    return { call: () => fn({ month: '2026-12' }), run };
  }

  it('throws "waits for it" before 02:00 on 1 Jan and does not score', async () => {
    const { call, run } = handler(at('2027-01-01T01:30:00+05:00'));
    await expect(call()).rejects.toThrow(/ends at 2:00 AM; scoring waits for it/);
    expect(run).not.toHaveBeenCalled();
  });

  it('scores at exactly 02:00 and after', async () => {
    const { call, run } = handler(monthWindow('2026-12').end);
    await call();
    expect(run).toHaveBeenCalledWith('2026-12');
  });
});

describe('slice 9: perf-month company month', () => {
  it('01:30 on 1 Jan PKT belongs to December; 02:00 to January', async () => {
    const { monthOf, inMonth, monthsToEnsure, taskBelongsToMonth } = await import('../performance/rules/perf-month');
    expect(monthOf(at('2027-01-01T01:30:00+05:00'))).toBe('2026-12');
    expect(monthOf(at('2027-01-01T02:00:00+05:00'))).toBe('2027-01');
    expect(inMonth(at('2027-01-01T01:59:59.999+05:00'), '2026-12')).toBe(true);
    expect(inMonth(at('2027-01-01T02:00:00+05:00'), '2026-12')).toBe(false);
    expect(monthWindow('2026-11').start).toEqual(at('2026-11-01T02:00:00+05:00'));
    expect(monthsToEnsure(at('2027-01-01T01:30:00+05:00'))).toEqual(['2026-11', '2026-12']);
    expect(monthsToEnsure(at('2027-01-01T02:05:00+05:00'))).toEqual(['2026-12', '2027-01']);
    expect(taskBelongsToMonth({ personal: false, deadline: at('2027-01-01T01:00:00+05:00') }, '2026-12')).toBe(true);
    expect(taskBelongsToMonth({ personal: true, deadline: at('2027-01-01T01:00:00+05:00') }, '2026-12')).toBe(false);
  });
});
