import { Inject, Injectable } from '@nestjs/common';
import { addDays, dbDate, pkDate } from '../common/pakistan-time';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { keepsOffTheClock, onTheClock, spanOf, type ClockSpan, type RecordFacts } from './rules/on-the-clock';

/**
 * The owner's rule for Module 4: an employee's activity is recorded only between their check-in and check-out (see
 * rules/on-the-clock.ts for what that covers and what is always recorded).
 *
 * The check happens when the buffered records are written (every second), not while the request is answered, and it uses
 * the time the record is ABOUT (occurredAt), not the time it is written. So a signal made one second before check-in is
 * dropped even if the check-in is saved before the buffer is written, and the answer to the person's request never waits for it.
 * One query per write finds the attendance records of everyone in the batch.
 *
 * ACTIVITY_ONLY_WHEN_CHECKED_IN=off switches the rule off: everything is kept as before.
 */
@Injectable()
export class ActivityClockGate {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  get enabled(): boolean {
    return this.env.ACTIVITY_ONLY_WHEN_CHECKED_IN === 'on';
  }

  /**
   * Each person's check-in to check-out spans that can touch [from, to]: one span per attendance session (the gaps between
   * sessions are off the clock), corrected times where approved; an open session runs on (to null). A session belongs to the
   * work day of its check-in, which can be the calendar day before (noon to noon), so the day before `from` is read as well.
   * Old days that were never closed (legacy_unclosed) switch nothing on.
   */
  async spansFor(employeeIds: string[], from: Date, to: Date): Promise<Map<string, ClockSpan[]>> {
    const spans = new Map<string, ClockSpan[]>();
    if (!employeeIds.length) return spans;
    const rows = await this.prisma.attendanceSession.findMany({
      where: { employeeId: { in: [...new Set(employeeIds)] }, state: 'active', workDate: { gte: dbDate(addDays(pkDate(from), -1)), lte: dbDate(pkDate(to)) } },
      select: { employeeId: true, checkInAt: true, checkOutAt: true, correctedCheckInAt: true, correctedCheckOutAt: true },
    });
    for (const row of rows) {
      const span = spanOf(row);
      if (!span) continue;
      const list = spans.get(row.employeeId);
      if (list) list.push(span);
      else spans.set(row.employeeId, [span]);
    }
    return spans;
  }

  /**
   * The records that may be saved: the ones kept whatever the time, and the ones made while the person was checked in.
   * Throws when the attendance records cannot be read: the caller keeps the records for the next write (never writes them
   * unchecked, and never loses them because of a read that failed).
   */
  async apply<E extends RecordFacts & { employeeId: string; occurredAt: Date }, B extends { employeeId: string; at: Date }>(
    events: E[],
    beats: B[],
  ): Promise<{ events: E[]; beats: B[] }> {
    if (!this.enabled) return { events, beats };
    const gated = events.filter((e) => !keepsOffTheClock(e));
    if (!gated.length && !beats.length) return { events, beats };

    const times = [...gated.map((e) => e.occurredAt.getTime()), ...beats.map((b) => b.at.getTime())];
    const spans = await this.spansFor(
      [...gated.map((e) => e.employeeId), ...beats.map((b) => b.employeeId)],
      new Date(Math.min(...times)),
      new Date(Math.max(...times)),
    );
    const checkedIn = (employeeId: string, at: Date) => onTheClock(at, spans.get(employeeId) ?? []);
    return {
      events: events.filter((e) => keepsOffTheClock(e) || checkedIn(e.employeeId, e.occurredAt)),
      beats: beats.filter((b) => checkedIn(b.employeeId, b.at)),
    };
  }
}
