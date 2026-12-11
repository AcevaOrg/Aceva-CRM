/**
 * The time limit of one home widget (design 5.4: "a 2 second limit each"). Pure: no Nest, no Prisma, no database.
 */

/** The most time one widget may take. A slower widget is cut and shown as `error`; the others are not held up. */
export const HOME_WIDGET_TIMEOUT_MS = 2000;

/** What the person sees when a widget failed or was cut: never a technical detail (no stack trace, no SQL, no table name). */
export const HOME_WIDGET_ERROR_MESSAGE = 'This part could not be loaded just now. It is tried again on the next refresh.';

export class WidgetTimeoutError extends Error {
  constructor(ms: number) {
    super(`The widget took longer than ${ms} ms`);
    this.name = 'WidgetTimeoutError';
  }
}

/**
 * `work` or a timeout, whichever comes first. A late answer (or a late failure) of `work` is ignored, and the timer never outlives the
 * race (a pending timer would keep a test process or a shutdown waiting).
 */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new WidgetTimeoutError(ms)), ms);
  });
  // If the timeout wins, `work` may still fail later: that must not become an unhandled rejection.
  work.catch(() => undefined);
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
