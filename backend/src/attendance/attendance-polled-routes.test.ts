import 'reflect-metadata';
import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { REQUIRED_PERMISSIONS, SESSION_ACTIVITY } from '../access/decorators';
import { AttendanceController } from './attendance.controller';

/**
 * Routes the website reads on its own every minute must not count as the person being active, or a forgotten open tab would keep the
 * session (and the 30-minute idle check-out) from ever running out (docs/PLAN-UI-CLEANUP-HOURS-BEHIND.md, H14).
 */
describe('attendance routes polled by the website', () => {
  const countsWhen = (handler: keyof AttendanceController) =>
    Reflect.getMetadata(SESSION_ACTIVITY, AttendanceController.prototype[handler]) as ((r: Request) => boolean) | undefined;

  it.each(['today', 'myHours'] as const)('%s never counts as activity', (handler) => {
    const when = countsWhen(handler);
    expect(when).toBeTypeOf('function');
    expect(when!({} as Request)).toBe(false);
    expect(when!({ query: { empId: 'ACV-0001' }, body: {} } as unknown as Request)).toBe(false);
  });

  it('H14 GET /attendance/me/hours is the own-figures route: attendance.self, no employee in the path', () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS, AttendanceController.prototype.myHours)).toEqual(['attendance.self']);
    expect(Reflect.getMetadata('path', AttendanceController.prototype.myHours)).toBe('me/hours');
  });

  it('an ordinary route still counts as activity (no mark)', () => {
    expect(countsWhen('checkIn')).toBeUndefined();
  });
});
