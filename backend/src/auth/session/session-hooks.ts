import { Injectable } from '@nestjs/common';

/**
 * What the attendance module offers the session code (attendance plan 7.6, 7.7).
 *  - `closeIfIdle` checks the person's open attendance session: if they have been inactive for more than 30 minutes it is
 *    closed at their last activity. It answers whether the person still has an open attendance session afterwards
 *    (`open: true` = still checked in).
 *  - `hasOpenSession` answers, without changing anything, whether the person has an open attendance session right now. The
 *    2:00 AM sign-out asks it before it lets a session marked "on the clock" go on: the attendance table is the truth, the
 *    `sessions.on_the_clock` mark only a quick first answer that can be out of date.
 */
export interface AttendanceSessionHook {
  closeIfIdle(employeeId: string): Promise<{ open: boolean }>;
  hasOpenSession(employeeId: string): Promise<boolean>;
}

/**
 * A small registry, so the session code can call the attendance module without importing it (Attendance imports Auth, never
 * the other way round, so there is no circular module). The attendance module registers its idle service here when it starts.
 * With nothing registered, the session code skips the idle call, and nobody is treated as checked in at 2:00 AM.
 */
@Injectable()
export class SessionHooks {
  private attendanceHook: AttendanceSessionHook | null = null;

  /**
   * Registers the attendance hook. Registering the same hook again is harmless; a DIFFERENT hook while one is registered is
   * refused, so nothing can quietly replace the attendance module's answer to "is this person checked in?".
   */
  register(hook: AttendanceSessionHook): void {
    if (this.attendanceHook && this.attendanceHook !== hook) throw new Error('An attendance session hook is already registered');
    this.attendanceHook = hook;
  }

  get attendance(): AttendanceSessionHook | null {
    return this.attendanceHook;
  }

  /** TESTS ONLY: forgets the registered hook, so a test can register a fake one in its place. Never called by the app. */
  resetForTests(): void {
    this.attendanceHook = null;
  }
}
