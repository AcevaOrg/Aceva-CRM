/**
 * One idle timer for all tabs (attendance-sessions plan, slice 0, M3 / S2).
 *
 * Every Aceva tab of a browser shares one web session (one cookie). Each tab used to keep its own "last input" time, so a tab
 * nobody touched reached 30 minutes and signed the whole session out while the person was working in another tab. Now each
 * tab tells the others when the mouse or keyboard is used, and the countdown and the "still here" heartbeat read the newest
 * input of any tab. A sign-out in one tab is announced too, so the other tabs go to the login screen at once.
 *
 * The tabs talk through `BroadcastChannel`; where a browser has none, through a `localStorage` key and the `storage` event
 * (which fires in every other tab of the same site). This file has no React and no browser globals in its logic, so it is
 * tested with a fake channel; `browserTransport()` is the only part that touches `window`.
 */

/** What one tab tells the others. */
export type SharedActivityMessage = { kind: "input"; at: number } | { kind: "signed_out" };

/** The pipe between tabs. A message is never delivered back to the tab that sent it. */
export interface ActivityTransport {
  post(message: SharedActivityMessage): void;
  subscribe(listener: (message: SharedActivityMessage) => void): () => void;
  close(): void;
}

/** Whose input to read: this tab's own (the finance screens' 10-minute limit is per screen), or the newest of any tab. */
export type InputScope = "own" | "any";

export interface SharedActivity {
  /** The mouse or keyboard was used in this tab (or "Stay signed in" was pressed). */
  markInput(): void;
  /** The last input time (ms since 1970): this tab's own, or the newest of any tab. 0 before any input. */
  lastInput(scope: InputScope): number;
  /** Was there input after `since` (ms)? Used by the heartbeat: "the mouse or keyboard was used this minute". */
  inputSince(since: number, scope: InputScope): boolean;
  /** This tab signed out: tell the others. */
  announceSignOut(): void;
  /** Another tab signed out. Returns a function that stops listening. */
  onSignOut(listener: () => void): () => void;
  close(): void;
}

/**
 * Mouse moves fire many times a second: tell the other tabs at most once a second. A tab can so be told an input up to a
 * second late, which does not matter for a 30-minute (or 10-minute) limit; the tab itself always keeps its exact time.
 */
export const POST_EVERY_MS = 1_000;

const STORAGE_KEY = "aceva-shared-activity";
const CHANNEL_NAME = "aceva-shared-activity";

function isMessage(value: unknown): value is SharedActivityMessage {
  if (!value || typeof value !== "object") return false;
  const m = value as { kind?: unknown; at?: unknown };
  if (m.kind === "signed_out") return true;
  return m.kind === "input" && typeof m.at === "number" && Number.isFinite(m.at);
}

export function createSharedActivity(transport: ActivityTransport | null, opts: { now?: () => number } = {}): SharedActivity {
  const now = opts.now ?? Date.now;
  let own = 0;
  let newest = 0;
  let lastPosted = Number.NEGATIVE_INFINITY;
  const signOutListeners = new Set<() => void>();

  // What the other tabs say: a newer input moves "newest" forward (never back), but never past this tab's own clock: a message
  // from the future (another tab's clock ahead, or a forged storage value) would otherwise stop the idle countdown for good.
  // A sign-out is passed to the listeners.
  const stop =
    transport?.subscribe((message) => {
      if (!isMessage(message)) return;
      if (message.kind === "input") newest = Math.max(newest, Math.min(message.at, now()));
      else signOutListeners.forEach((fn) => fn());
    }) ?? (() => undefined);

  return {
    markInput() {
      const at = now();
      // Input here happens NOW: it is the newest input of any tab, even if the clock was set back (a time saved before the jump
      // would lie in the future and keep the countdown from ever reaching the end).
      own = at;
      newest = at;
      if (at < lastPosted || at - lastPosted >= POST_EVERY_MS) {
        lastPosted = at;
        transport?.post({ kind: "input", at });
      }
    },
    lastInput: (scope) => (scope === "own" ? own : newest),
    inputSince: (since, scope) => (scope === "own" ? own : newest) > since,
    announceSignOut: () => transport?.post({ kind: "signed_out" }),
    onSignOut(listener) {
      signOutListeners.add(listener);
      return () => signOutListeners.delete(listener);
    },
    close() {
      stop();
      signOutListeners.clear();
      transport?.close();
    },
  };
}

/** The session store as far as the shared sign-out needs it (the app's zustand store in the browser, a fake in tests). */
export interface SignOutStore {
  stage(): string;
  /** Forget the login on this screen only (the server session is already gone). */
  signOutLocal(): void;
  /** Called with the new and the previous stage after every change. */
  subscribe(listener: (stage: string, before: string) => void): () => void;
}

/**
 * S2: a sign-out in one tab sends the others to the login screen. When this tab signs out it tells the others; when another tab
 * signs out it forgets the login here. Repeating another tab's sign-out is NOT announced again, so the tabs never echo it back
 * and forth. Returns a function that stops both.
 */
export function linkSignOut(activity: SharedActivity, store: SignOutStore): () => void {
  let fromOtherTab = false;
  const stopHearing = activity.onSignOut(() => {
    if (store.stage() === "signed_out") return;
    fromOtherTab = true;
    try {
      store.signOutLocal();
    } finally {
      fromOtherTab = false;
    }
  });
  const stopWatching = store.subscribe((stage, before) => {
    if (!fromOtherTab && before === "signed_in" && stage === "signed_out") activity.announceSignOut();
  });
  return () => {
    stopHearing();
    stopWatching();
  };
}

/**
 * The `localStorage` fallback. Each message is written under one key with a fresh random part, so the same message twice is
 * still a change (and so still a `storage` event in the other tabs). A storage that refuses the write is ignored: the tab
 * then simply works on its own, as before.
 */
export function createStorageTransport(
  storage: Pick<Storage, "setItem">,
  listen: (handler: (event: { key: string | null; newValue: string | null }) => void) => () => void,
): ActivityTransport {
  const stops = new Set<() => void>();
  return {
    post(message) {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify({ n: `${Date.now()}-${Math.random().toString(36).slice(2)}`, message }));
      } catch {
        // Private mode or a full storage: the other tabs are not told.
      }
    },
    subscribe(listener) {
      const stop = listen((event) => {
        if (event.key !== STORAGE_KEY || !event.newValue) return;
        try {
          const parsed = JSON.parse(event.newValue) as { message?: unknown };
          if (isMessage(parsed.message)) listener(parsed.message);
        } catch {
          // Not ours, or broken: ignored.
        }
      });
      stops.add(stop);
      return () => {
        stop();
        stops.delete(stop);
      };
    },
    close() {
      stops.forEach((stop) => stop());
      stops.clear();
    },
  };
}

/** The real pipe in a browser: `BroadcastChannel`, else the `localStorage` fallback, else none (server render, old browser). */
export function browserTransport(): ActivityTransport | null {
  if (typeof window === "undefined") return null;
  const channel = openChannel();
  if (channel) {
    const listeners = new Set<(m: SharedActivityMessage) => void>();
    channel.onmessage = (event: MessageEvent) => {
      if (isMessage(event.data)) listeners.forEach((fn) => fn(event.data));
    };
    return {
      post: (message) => {
        try {
          channel.postMessage(message);
        } catch {
          // A closed or broken channel: the other tabs are not told this time.
        }
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      close() {
        listeners.clear();
        channel.close();
      },
    };
  }
  return storageTransport();
}

/** A BroadcastChannel, or null where the browser has none or refuses to open one (some privacy modes throw). */
function openChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(CHANNEL_NAME);
  } catch {
    return null;
  }
}

function storageTransport(): ActivityTransport | null {
  try {
    const storage = window.localStorage;
    return createStorageTransport(storage, (handler) => {
      const onStorage = (event: StorageEvent) => handler({ key: event.key, newValue: event.newValue });
      window.addEventListener("storage", onStorage);
      return () => window.removeEventListener("storage", onStorage);
    });
  } catch {
    return null;
  }
}
