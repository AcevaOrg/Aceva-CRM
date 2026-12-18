import { describe, expect, it } from 'vitest';
import { SessionHooks, type AttendanceSessionHook } from './session-hooks';

const hook = (): AttendanceSessionHook => ({ closeIfIdle: async () => ({ open: false }), hasOpenSession: async () => false });

describe('the session hooks registry', () => {
  it('is empty until the attendance module registers', () => {
    expect(new SessionHooks().attendance).toBeNull();
  });

  it('keeps the registered hook; registering the same one again is harmless', () => {
    const hooks = new SessionHooks();
    const a = hook();
    hooks.register(a);
    hooks.register(a);
    expect(hooks.attendance).toBe(a);
  });

  it('refuses a different hook while one is registered (nothing can quietly replace the answer)', () => {
    const hooks = new SessionHooks();
    const a = hook();
    hooks.register(a);
    expect(() => hooks.register(hook())).toThrow(/already registered/);
    expect(hooks.attendance).toBe(a);
  });

  it('resetForTests forgets it, so a test can register a fake', () => {
    const hooks = new SessionHooks();
    hooks.register(hook());
    hooks.resetForTests();
    expect(hooks.attendance).toBeNull();
    const fake = hook();
    hooks.register(fake);
    expect(hooks.attendance).toBe(fake);
  });
});
