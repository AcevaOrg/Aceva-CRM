import { describe, expect, it } from 'vitest';
import type { Env } from '../config/env';
import { ActivityClockGate } from './activity-clock-gate.service';

/** The check-in rule at the point where records are written, with the attendance sessions table as a stub. */
const pk = (time: string, day = '2027-03-01') => new Date(`${day}T${time}:00+05:00`);

interface AttendanceRow {
  employeeId: string;
  workDate: Date;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  correctedCheckInAt: Date | null;
  correctedCheckOutAt: Date | null;
  state?: 'active' | 'legacy_unclosed';
}
const row = (employeeId: string, checkInAt: Date | null, checkOutAt: Date | null, extra: Partial<AttendanceRow> = {}): AttendanceRow => ({
  employeeId,
  workDate: new Date('2027-03-01T00:00:00.000Z'),
  checkInAt,
  checkOutAt,
  correctedCheckInAt: null,
  correctedCheckOutAt: null,
  ...extra,
});

function gateWith(rows: AttendanceRow[], setting: 'on' | 'off' = 'on') {
  const calls: unknown[] = [];
  const state = { fail: false };
  const prisma = {
    attendanceSession: {
      findMany: async (args: { where: { employeeId: { in: string[] }; state?: string; workDate: { gte: Date; lte: Date } } }) => {
        calls.push(args);
        if (state.fail) throw new Error('attendance could not be read');
        return rows.filter(
          (r) => args.where.employeeId.in.includes(r.employeeId) && (!args.where.state || (r.state ?? 'active') === args.where.state) && r.workDate >= args.where.workDate.gte && r.workDate <= args.where.workDate.lte,
        );
      },
    },
  };
  const gate = new ActivityClockGate(prisma as never, { ACTIVITY_ONLY_WHEN_CHECKED_IN: setting } as Env);
  return { gate, calls, state };
}

const event = (employeeId: string, at: Date, action = 'screen_view') => ({ employeeId, occurredAt: at, action, id: `${employeeId}-${action}-${at.toISOString()}` });
const beat = (employeeId: string, at: Date) => ({ employeeId, at, active: true });

describe('ActivityClockGate.apply', () => {
  it('keeps what happened between check-in and check-out and drops the rest', async () => {
    const { gate } = gateWith([row('a', pk('09:00'), pk('18:00'))]);
    const kept = await gate.apply([event('a', pk('08:55')), event('a', pk('09:30')), event('a', pk('18:30'))], [beat('a', pk('08:59')), beat('a', pk('12:00')), beat('a', pk('19:00'))]);
    expect(kept.events.map((e) => e.occurredAt)).toEqual([pk('09:30')]);
    expect(kept.beats.map((b) => b.at)).toEqual([pk('12:00')]);
  });

  it('one span per session: the gap between two sessions is off the clock; an open session runs on', async () => {
    const { gate } = gateWith([row('a', pk('15:00'), pk('17:00')), row('a', pk('18:00'), pk('19:00')), row('a', pk('20:00'), null)]);
    const kept = await gate.apply([event('a', pk('16:00')), event('a', pk('17:30')), event('a', pk('18:30')), event('a', pk('19:30')), event('a', pk('23:00'))], [beat('a', pk('17:40'))]);
    expect(kept.events.map((e) => e.occurredAt)).toEqual([pk('16:00'), pk('18:30'), pk('23:00')]);
    expect(kept.beats).toHaveLength(0);
  });

  it('an old day that was never closed (legacy_unclosed) switches nothing on', async () => {
    const { gate, calls } = gateWith([row('a', pk('09:00'), null, { state: 'legacy_unclosed' })]);
    const kept = await gate.apply([event('a', pk('10:00'))], []);
    expect(kept.events).toHaveLength(0);
    expect((calls[0] as { where: { state: string } }).where.state).toBe('active');
  });

  it('judges each person by their own check-in', async () => {
    const { gate } = gateWith([row('a', pk('09:00'), pk('18:00')), row('b', pk('13:00'), null)]);
    const kept = await gate.apply([event('a', pk('10:00')), event('b', pk('10:00')), event('b', pk('14:00')), event('c', pk('10:00'))], []);
    expect(kept.events.map((e) => `${e.employeeId}@${e.occurredAt.toISOString()}`)).toEqual([`a@${pk('10:00').toISOString()}`, `b@${pk('14:00').toISOString()}`]);
  });

  it('always keeps sign-ins, refused attempts and the other safety records, with no check-in at all', async () => {
    const { gate, calls } = gateWith([]);
    const records = ['login', 'logout', 'login_failed', 'security', 'blocked', 'sensitive_view', 'export'].map((action) => event('a', pk('03:00'), action));
    const kept = await gate.apply(records, []);
    expect(kept.events).toHaveLength(records.length);
    expect(calls).toHaveLength(0); // nothing to check, so the attendance table is not even read
  });

  it('reads the attendance table once for the whole batch', async () => {
    const { gate, calls } = gateWith([row('a', pk('09:00'), pk('18:00'))]);
    await gate.apply([event('a', pk('10:00')), event('b', pk('10:00')), event('a', pk('11:00'))], [beat('a', pk('10:01')), beat('c', pk('10:02'))]);
    expect(calls).toHaveLength(1);
  });

  it('uses the corrected times of a record', async () => {
    const { gate } = gateWith([row('a', pk('09:40'), pk('17:00'), { correctedCheckInAt: pk('09:00'), correctedCheckOutAt: pk('18:00') })]);
    const kept = await gate.apply([event('a', pk('09:10')), event('a', pk('17:30')), event('a', pk('18:30'))], []);
    expect(kept.events.map((e) => e.occurredAt)).toEqual([pk('09:10'), pk('17:30')]);
  });

  it('finds the record of the evening before for a night shift that runs past midnight', async () => {
    const night = row('a', pk('19:05'), pk('01:50', '2027-03-02'));
    const { gate } = gateWith([night]);
    const kept = await gate.apply([event('a', pk('00:30', '2027-03-02')), event('a', pk('01:55', '2027-03-02'))], [beat('a', pk('01:00', '2027-03-02'))]);
    expect(kept.events.map((e) => e.occurredAt)).toEqual([pk('00:30', '2027-03-02')]);
    expect(kept.beats).toHaveLength(1);
  });

  it('drops a record for a person who never checked in that day (a record with no check-in, made only by a correction)', async () => {
    const { gate } = gateWith([row('a', null, null)]);
    const kept = await gate.apply([event('a', pk('10:00'))], [beat('a', pk('10:00'))]);
    expect(kept).toEqual({ events: [], beats: [] });
  });

  it('refuses to decide when the attendance records cannot be read (the caller keeps the records and tries again)', async () => {
    const { gate, state } = gateWith([row('a', pk('09:00'), pk('18:00'))]);
    state.fail = true;
    await expect(gate.apply([event('a', pk('10:00'))], [])).rejects.toThrow('attendance could not be read');
    // ...but a batch that needs no check (only safety records) never depends on it
    await expect(gate.apply([event('a', pk('10:00'), 'login')], [])).resolves.toMatchObject({ events: [{ action: 'login' }] });
  });

  it('is switched off by ACTIVITY_ONLY_WHEN_CHECKED_IN=off: everything is kept and nothing is read', async () => {
    const { gate, calls } = gateWith([], 'off');
    expect(gate.enabled).toBe(false);
    const kept = await gate.apply([event('a', pk('03:00'))], [beat('a', pk('03:00'))]);
    expect(kept.events).toHaveLength(1);
    expect(kept.beats).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });
});

describe('ActivityClockGate.spansFor', () => {
  it('gives each person their spans and nothing for a person without one', async () => {
    const { gate } = gateWith([row('a', pk('09:00'), pk('18:00')), row('b', null, null)]);
    const spans = await gate.spansFor(['a', 'b', 'c'], pk('09:00'), pk('18:00'));
    expect([...spans.keys()]).toEqual(['a']);
    expect(spans.get('a')).toEqual([{ from: pk('09:00'), to: pk('18:00') }]);
  });

  it('reads the day before the first moment too (a night shift started then)', async () => {
    const { gate, calls } = gateWith([]);
    await gate.spansFor(['a'], pk('00:30', '2027-03-02'), pk('01:00', '2027-03-02'));
    const where = (calls[0] as { where: { workDate: { gte: Date; lte: Date } } }).where.workDate;
    expect(where.gte.toISOString().slice(0, 10)).toBe('2027-03-01');
    expect(where.lte.toISOString().slice(0, 10)).toBe('2027-03-02');
  });

  it('reads nothing for nobody', async () => {
    const { gate, calls } = gateWith([]);
    expect((await gate.spansFor([], pk('09:00'), pk('10:00'))).size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});
