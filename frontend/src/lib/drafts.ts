/**
 * Unfinished forms kept on this computer, so a slip (another screen, a click outside the sheet, Esc, a reload) never
 * costs the person what they typed.
 *
 *  - One draft per form and per person: the key holds the Emp-ID, so two people sharing a browser never see each other's.
 *  - A draft is thrown away after DRAFT_MAX_AGE_MS, when the form is sent, when the person starts over, and when they
 *    press Sign out (a timed-out session keeps it: that was not their choice).
 *  - Nothing here leaves the browser. Storage that is blocked or full is not an error: the form simply works without a draft.
 *
 * The functions take the storage as a parameter so the rules can be tested without a browser.
 */
export const DRAFT_PREFIX = "aceva-draft:";
export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The part of the browser's Storage this file uses. */
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export interface Draft<T> {
  values: T;
  savedAt: number;
}

export const draftKey = (form: string, empId: string) => `${DRAFT_PREFIX}${form}:${empId}`;

function browserStore(): DraftStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null; // reading it can throw when the browser blocks site data
  }
}

function tabStore(): DraftStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

const OPEN_PREFIX = "aceva-draft-open:";
/**
 * Was the form's sheet still open when the person left the screen (another screen, a reload)? Kept per browser tab only:
 * a sheet the person closed themselves is marked closed, and a new tab never reopens an old one.
 */
export function readLeftOpen(key: string, store: DraftStore | null = tabStore()): boolean {
  try {
    return store?.getItem(OPEN_PREFIX + key) === "1";
  } catch {
    return false;
  }
}
export function writeLeftOpen(key: string, open: boolean, store: DraftStore | null = tabStore()): void {
  try {
    if (open) store?.setItem(OPEN_PREFIX + key, "1");
    else store?.removeItem(OPEN_PREFIX + key);
  } catch {
    /* the browser would not keep it: the sheet just does not reopen by itself */
  }
}

/** The stored text of a draft, or null. Used as the "snapshot" of the store, so it must be a plain string. */
export function readDraftRaw(key: string, store: DraftStore | null = browserStore()): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Reads the text of a draft. A draft that is too old, damaged or of another shape is removed and counts as none. */
export function parseDraft<T>(raw: string | null, now = Date.now()): Draft<T> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const { values, savedAt } = parsed as Partial<Draft<T>>;
    if (!values || typeof values !== "object" || typeof savedAt !== "number") return null;
    if (now - savedAt > DRAFT_MAX_AGE_MS || savedAt > now + 60_000) return null;
    return { values, savedAt };
  } catch {
    return null;
  }
}

/** Safe to call while a screen is drawing: it only reads. (Old drafts are removed by pruneDrafts, never here.) */
export function readDraft<T>(key: string, now = Date.now(), store: DraftStore | null = browserStore()): Draft<T> | null {
  return parseDraft<T>(readDraftRaw(key, store), now);
}

/** Removes the drafts that are too old or damaged. Called when a form with a draft opens. */
export function pruneDrafts(now = Date.now(), store: DraftStore | null = browserStore()): void {
  if (!store) return;
  try {
    const stale: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (k?.startsWith(DRAFT_PREFIX) && !parseDraft(store.getItem(k), now)) stale.push(k);
    }
    stale.forEach((k) => store.removeItem(k));
  } catch {
    /* storage went away */
  }
}

const listeners = new Set<() => void>();
/** Runs `listener` whenever a draft changes: in this tab at once, in another tab when its storage event arrives. */
export function subscribeDrafts(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(DRAFT_PREFIX)) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}
const announce = () => listeners.forEach((l) => l());

/** Saves a draft. Returns false when the browser would not keep it (blocked or full). */
export function writeDraft<T>(key: string, values: T, now = Date.now(), store: DraftStore | null = browserStore()): boolean {
  if (!store) return false;
  try {
    const body: Draft<T> = { values, savedAt: now };
    store.setItem(key, JSON.stringify(body));
    announce();
    return true;
  } catch {
    return false;
  }
}

export function clearDraft(key: string, store: DraftStore | null = browserStore()): void {
  try {
    store?.removeItem(key);
  } catch {
    /* nothing to clear */
  }
  announce();
}

/** Removes every draft on this computer (Sign out). */
export function clearAllDrafts(store: DraftStore | null = browserStore()): void {
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (k?.startsWith(DRAFT_PREFIX)) keys.push(k);
    }
    keys.forEach((k) => store.removeItem(k));
  } catch {
    /* storage went away: nothing left to clear */
  }
  announce();
}

/**
 * Puts a saved draft over the form's normal starting values, field by field. A saved value is used only when it is the
 * same kind of value as the starting one (text for text, number for number) and, for a field with a fixed list of
 * answers, one of them; anything else keeps the starting value. So a draft saved by an older version of the form, or
 * one that was edited by hand, can never put the form in a state it cannot be in.
 */
export function mergeDraft<T extends Record<string, string | number | boolean>>(defaults: T, saved: unknown, choices: Partial<Record<keyof T, readonly (string | number)[]>> = {}): T {
  if (!saved || typeof saved !== "object") return { ...defaults };
  const from = saved as Record<string, unknown>;
  const out: Record<string, string | number | boolean> = { ...defaults };
  for (const key of Object.keys(defaults)) {
    const value = from[key];
    if (typeof value !== typeof defaults[key]) continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    const allowed = choices[key as keyof T];
    if (allowed && !allowed.includes(value as string | number)) continue;
    out[key] = value as string | number | boolean;
  }
  return out as T;
}

/** True when none of the listed fields differs from its starting value: nothing worth keeping a draft for. */
export function isUntouched<T extends Record<string, unknown>>(values: T, baseline: T, keys: readonly (keyof T)[]): boolean {
  return keys.every((k) => (values[k] ?? "") === (baseline[k] ?? ""));
}
