import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

/** API errors in the shared shape { statusCode, code, message } (docs/API.md). */
export const badRequest = (code: string, message: string) => new BadRequestException({ statusCode: 400, code, message });
export const conflict = (code: string, message: string) => new ConflictException({ statusCode: 409, code, message });
export const forbidden = (code: string, message: string) => new ForbiddenException({ statusCode: 403, code, message });
export const notFound = (message = 'Not found') => new NotFoundException({ statusCode: 404, code: 'not_found', message });

export const periodLocked = (month: string) => conflict('period_locked', `Attendance and leave for ${month} are locked for payroll`);

export const sessionNotFound = () => new NotFoundException({ statusCode: 404, code: 'session_not_found', message: 'That session is not one of yours on that day' });
export const overlapsSession = () => conflict('overlaps_session', 'These times overlap another attendance session');
/** Security M1: at most 30 sessions per person per work day (live and added by corrections). */
export const tooManySessions = () => conflict('too_many_sessions', 'This day already has the most attendance sessions allowed (30)');
/** Security M1: a new check-in must come at least 30 seconds after the last check-out. */
export const tooSoonAfterCheckOut = () => conflict('too_soon_after_check_out', 'You checked out a moment ago. Wait 30 seconds before checking in again');

/**
 * True when the database refused a session because it overlaps another one of the person (trigger attendance_sessions_no_overlap,
 * marker "(overlaps_session)"). Two check-ins at the same moment can meet this rule instead of the one-open-session index.
 */
export function isOverlapError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current && depth < 5; depth++) {
    const e = current as { message?: unknown; cause?: unknown; meta?: unknown };
    if (typeof e.message === 'string' && e.message.includes('(overlaps_session)')) return true;
    if (e.meta && JSON.stringify(e.meta).includes('(overlaps_session)')) return true;
    current = e.cause;
  }
  return false;
}
