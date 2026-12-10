import { describe, expect, it } from 'vitest';
import { isStaleEvent, NOTIFICATION_MAX_EVENT_AGE_HOURS } from './event-age';

const NOW = new Date('2026-11-20T09:00:00.000Z');
const HOUR = 3_600_000;
const before = (ms: number) => new Date(NOW.getTime() - ms);

describe('isStaleEvent', () => {
  it('the cutoff is 48 hours', () => {
    expect(NOTIFICATION_MAX_EVENT_AGE_HOURS).toBe(48);
  });

  it('exactly at the cutoff is not stale', () => {
    expect(isStaleEvent(before(48 * HOUR), NOW, 48)).toBe(false);
    expect(isStaleEvent(before(NOTIFICATION_MAX_EVENT_AGE_HOURS * HOUR), NOW, NOTIFICATION_MAX_EVENT_AGE_HOURS)).toBe(false);
  });

  it('one millisecond past the cutoff is stale', () => {
    expect(isStaleEvent(before(48 * HOUR + 1), NOW, 48)).toBe(true);
    expect(isStaleEvent(before(48 * HOUR - 1), NOW, 48)).toBe(false);
  });

  it('a fresh event and one made this instant are not stale', () => {
    expect(isStaleEvent(before(5 * 60_000), NOW, 48)).toBe(false);
    expect(isStaleEvent(NOW, NOW, 48)).toBe(false);
  });

  it('an old event from the first-start flood (a week old) is stale', () => {
    expect(isStaleEvent(before(7 * 24 * HOUR), NOW, NOTIFICATION_MAX_EVENT_AGE_HOURS)).toBe(true);
  });

  it('an event stamped slightly in the future (clock skew) is not stale', () => {
    expect(isStaleEvent(new Date(NOW.getTime() + 2_000), NOW, 48)).toBe(false);
  });

  it('uses the number of hours it is given', () => {
    expect(isStaleEvent(before(HOUR), NOW, 1)).toBe(false);
    expect(isStaleEvent(before(HOUR + 1), NOW, 1)).toBe(true);
    expect(isStaleEvent(before(0), NOW, 0)).toBe(false);
    expect(isStaleEvent(before(1), NOW, 0)).toBe(true);
    expect(isStaleEvent(before(90 * 60_000), NOW, 1.5)).toBe(false);
    expect(isStaleEvent(before(90 * 60_000 + 1), NOW, 1.5)).toBe(true);
  });

  it('does not depend on the time zone or on a day boundary: 48 hours across midnight and a month end', () => {
    const now = new Date('2026-12-01T00:00:00.000Z');
    expect(isStaleEvent(new Date('2026-11-29T00:00:00.000Z'), now, 48)).toBe(false);
    expect(isStaleEvent(new Date('2026-11-28T23:59:59.999Z'), now, 48)).toBe(true);
  });
});
