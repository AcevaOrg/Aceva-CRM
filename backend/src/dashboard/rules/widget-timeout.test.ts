import { describe, expect, it } from 'vitest';
import { HOME_WIDGET_ERROR_MESSAGE, HOME_WIDGET_TIMEOUT_MS, WidgetTimeoutError, withTimeout } from './widget-timeout';

const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
const laterFail = (ms: number) => new Promise<never>((_, reject) => setTimeout(() => reject(new Error('late failure with SELECT * FROM salaries')), ms));

describe('the limit of one widget', () => {
  it('is two seconds, as designed', () => {
    expect(HOME_WIDGET_TIMEOUT_MS).toBe(2000);
  });

  it('the error sentence is generic: no stack, no SQL, no table, no technical word', () => {
    expect(HOME_WIDGET_ERROR_MESSAGE.length).toBeLessThanOrEqual(300);
    expect(HOME_WIDGET_ERROR_MESSAGE).not.toMatch(/select|from|prisma|stack|error:|exception|undefined|null|sql|\bat \w+\./i);
  });

  it('returns the answer of work that is quick enough', async () => {
    await expect(withTimeout(later(5, 'fast'), 200)).resolves.toBe('fast');
  });

  it('passes on a failure of work that fails in time', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 200)).rejects.toThrow('boom');
  });

  it('cuts work that is too slow with a timeout error that names the limit', async () => {
    const started = Date.now();
    const err = await withTimeout(later(500, 'slow'), 30).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WidgetTimeoutError);
    expect((err as Error).message).toContain('30 ms');
    expect(Date.now() - started).toBeLessThan(400);
  });

  it('a failure that comes after the cut is swallowed (no unhandled rejection)', async () => {
    const unhandled: unknown[] = [];
    const on = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', on);
    try {
      await withTimeout(laterFail(60), 20).catch(() => undefined);
      await later(120, null);
    } finally {
      process.off('unhandledRejection', on);
    }
    expect(unhandled).toEqual([]);
  });
});
