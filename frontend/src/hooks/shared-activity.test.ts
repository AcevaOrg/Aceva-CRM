import { describe, expect, it } from "vitest";
import {
  type ActivityTransport,
  type SharedActivityMessage,
  createSharedActivity,
  createStorageTransport,
  linkSignOut,
} from "./shared-activity";
import { idleCountdown } from "./use-session-timers";

const MIN = 60_000;

/** A fake BroadcastChannel: every tab connected to the hub hears the others, never itself (like the real one). */
function fakeHub() {
  const ports = new Set<{ deliver: (m: SharedActivityMessage) => void }>();
  return {
    connect(): ActivityTransport {
      const listeners = new Set<(m: SharedActivityMessage) => void>();
      const port = { deliver: (m: SharedActivityMessage) => listeners.forEach((fn) => fn(m)) };
      ports.add(port);
      return {
        post: (m) => ports.forEach((p) => p !== port && p.deliver(structuredClone(m))),
        subscribe: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        close: () => ports.delete(port),
      };
    },
  };
}

/** Two tabs of the same browser on one fake clock. */
function twoTabs() {
  let now = 0;
  const clock = () => now;
  const hub = fakeHub();
  const a = createSharedActivity(hub.connect(), { now: clock });
  const b = createSharedActivity(hub.connect(), { now: clock });
  return { a, b, at: (ms: number) => (now = ms) };
}

describe("one idle timer for all tabs (AC4.4)", () => {
  it("tab A left alone for 30 minutes while tab B is used does not sign the person out", () => {
    const { a, b, at } = twoTabs();
    at(0);
    a.markInput();
    // The person works in tab B every 5 minutes; tab A is never touched.
    for (let t = 5 * MIN; t <= 45 * MIN; t += 5 * MIN) {
      at(t);
      b.markInput();
    }
    at(30 * MIN);
    expect(idleCountdown({ now: 30 * MIN, lastInput: a.lastInput("any"), limitMin: 30 }).secondsLeft).toBeGreaterThan(0);
    at(46 * MIN);
    expect(idleCountdown({ now: 46 * MIN, lastInput: a.lastInput("any"), limitMin: 30 }).secondsLeft).toBe(29 * 60);
  });

  it("with no input in either tab, both reach the end at 30 minutes", () => {
    const { a, b, at } = twoTabs();
    at(0);
    a.markInput();
    b.markInput();
    for (const tab of [a, b]) {
      expect(idleCountdown({ now: 30 * MIN - 1000, lastInput: tab.lastInput("any"), limitMin: 30 }).secondsLeft).toBe(1);
      expect(idleCountdown({ now: 30 * MIN, lastInput: tab.lastInput("any"), limitMin: 30 }).secondsLeft).toBe(0);
    }
  });

  it("a finance screen keeps its own 10-minute limit: left alone 10 minutes it still ends the session, whatever another tab does", () => {
    const { a: finance, b, at } = twoTabs();
    at(0);
    finance.markInput();
    at(9 * MIN);
    b.markInput();
    expect(idleCountdown({ now: 10 * MIN, lastInput: finance.lastInput("own"), limitMin: 10 }).secondsLeft).toBe(0);
    // ...while tab B's own 30-minute countdown went on from its input.
    expect(idleCountdown({ now: 10 * MIN, lastInput: b.lastInput("any"), limitMin: 30 }).secondsLeft).toBe(29 * 60);
  });

  it("input on a finance screen still counts for the other tabs", () => {
    const { a: finance, b, at } = twoTabs();
    at(0);
    b.markInput();
    at(25 * MIN);
    finance.markInput();
    expect(b.lastInput("any")).toBe(25 * MIN);
  });

  it("the heartbeat says 'used this minute' when any tab had input since the last beat", () => {
    const { a, b, at } = twoTabs();
    at(10_000);
    a.markInput();
    at(60_000);
    expect(a.inputSince(0, "any")).toBe(true);
    expect(b.inputSince(0, "any")).toBe(true);
    expect(b.inputSince(0, "own")).toBe(false);
    at(90_000);
    b.markInput();
    expect(a.inputSince(60_000, "any")).toBe(true);
    expect(a.inputSince(60_000, "own")).toBe(false);
    expect(a.inputSince(120_000, "any")).toBe(false);
  });

  it("an older input from another tab never moves the newest one backwards", () => {
    let now = 10 * MIN;
    const hub = fakeHub();
    const a = createSharedActivity(hub.connect(), { now: () => now });
    const other = hub.connect();
    a.markInput();
    other.post({ kind: "input", at: 2 * MIN });
    expect(a.lastInput("any")).toBe(10 * MIN);
    // A time ahead of this tab's clock is taken as "now", never later (review W1: it replaced "taken as it is").
    other.post({ kind: "input", at: 12 * MIN });
    expect(a.lastInput("any")).toBe(10 * MIN);
    now = 13 * MIN;
    other.post({ kind: "input", at: 12 * MIN });
    expect(a.lastInput("any")).toBe(12 * MIN);
    expect(a.lastInput("own")).toBe(10 * MIN);
  });

  it("a message from far in the future does not stop the idle countdown", () => {
    let now = 0;
    const hub = fakeHub();
    const a = createSharedActivity(hub.connect(), { now: () => now });
    const other = hub.connect();
    a.markInput();
    other.post({ kind: "input", at: 1e15 });
    expect(a.lastInput("any")).toBe(0);
    now = 30 * MIN;
    expect(idleCountdown({ now, lastInput: a.lastInput("any"), limitMin: 30 }).secondsLeft).toBe(0);
  });

  it("input after the clock was set back still counts, and is told to the other tabs", () => {
    let now = 50 * MIN;
    const posted: SharedActivityMessage[] = [];
    const transport: ActivityTransport = { post: (m) => posted.push(m), subscribe: () => () => undefined, close: () => undefined };
    const a = createSharedActivity(transport, { now: () => now });
    a.markInput();
    now = 20 * MIN; // the computer's clock steps back half an hour
    a.markInput();
    expect(a.lastInput("own")).toBe(20 * MIN);
    expect(a.lastInput("any")).toBe(20 * MIN);
    // The one-a-second limit does not swallow a message whose time went backwards.
    expect(posted).toEqual([
      { kind: "input", at: 50 * MIN },
      { kind: "input", at: 20 * MIN },
    ]);
    // The countdown runs from the new input, not from a time that now lies in the future.
    expect(idleCountdown({ now: 50 * MIN, lastInput: a.lastInput("any"), limitMin: 30 }).secondsLeft).toBe(0);
  });

  it("ignores messages it does not understand", () => {
    const hub = fakeHub();
    const a = createSharedActivity(hub.connect(), { now: () => 5 });
    const other = hub.connect();
    a.markInput();
    other.post({ kind: "input", at: Number.NaN } as SharedActivityMessage);
    other.post({ kind: "nonsense" } as unknown as SharedActivityMessage);
    other.post(null as unknown as SharedActivityMessage);
    expect(a.lastInput("any")).toBe(5);
  });

  it("does not flood the other tabs: at most one message a second while the mouse moves", () => {
    let now = 0;
    const posted: SharedActivityMessage[] = [];
    const transport: ActivityTransport = { post: (m) => posted.push(m), subscribe: () => () => undefined, close: () => undefined };
    const a = createSharedActivity(transport, { now: () => now });
    for (now = 0; now < 1000; now += 50) a.markInput();
    expect(posted).toHaveLength(1);
    now = 1000;
    a.markInput();
    expect(posted).toHaveLength(2);
    // The tab itself always knows its exact last input.
    expect(a.lastInput("own")).toBe(1000);
  });

  it("works on its own when the browser offers no way to talk to other tabs", () => {
    const a = createSharedActivity(null, { now: () => 42 });
    a.markInput();
    expect(a.lastInput("any")).toBe(42);
    expect(() => a.announceSignOut()).not.toThrow();
  });
});

describe("a sign-out in one tab sends the other tabs to the login screen (S2)", () => {
  it("tells the other tabs, not itself", () => {
    const hub = fakeHub();
    const a = createSharedActivity(hub.connect());
    const b = createSharedActivity(hub.connect());
    const c = createSharedActivity(hub.connect());
    const heard: string[] = [];
    a.onSignOut(() => heard.push("a"));
    b.onSignOut(() => heard.push("b"));
    c.onSignOut(() => heard.push("c"));
    a.announceSignOut();
    expect(heard.sort()).toEqual(["b", "c"]);
  });

  it("a closed tab hears nothing more", () => {
    const hub = fakeHub();
    const a = createSharedActivity(hub.connect());
    const b = createSharedActivity(hub.connect());
    let heard = 0;
    b.onSignOut(() => (heard += 1));
    b.close();
    a.announceSignOut();
    expect(heard).toBe(0);
  });
});

describe("the sign-out link between tabs never echoes", () => {
  /** A fake session store like the app's: signOutLocal changes the stage and tells the subscribers. */
  function fakeStore() {
    let stage = "signed_in";
    const listeners = new Set<(now: string, before: string) => void>();
    const setStage = (next: string) => {
      const before = stage;
      stage = next;
      listeners.forEach((fn) => fn(next, before));
    };
    return {
      store: {
        stage: () => stage,
        signOutLocal: () => setStage("signed_out"),
        subscribe: (fn: (now: string, before: string) => void) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      },
      setStage,
    };
  }

  it("one sign-out reaches every other tab once, and none of them announces it again", () => {
    const hub = fakeHub();
    const posts: SharedActivityMessage[] = [];
    const spy = (t: ActivityTransport): ActivityTransport => ({ ...t, post: (m) => (posts.push(m), t.post(m)) });
    const tabs = [0, 1, 2].map(() => {
      const s = fakeStore();
      const activity = createSharedActivity(spy(hub.connect()));
      linkSignOut(activity, s.store);
      return s;
    });
    tabs[0].setStage("signed_out"); // the person pressed Sign out in tab 1
    expect(tabs.map((t) => t.store.stage())).toEqual(["signed_out", "signed_out", "signed_out"]);
    expect(posts).toEqual([{ kind: "signed_out" }]);
  });

  it("only a signed-in tab announces, and stopping the link stops both directions", () => {
    const hub = fakeHub();
    const a = fakeStore();
    const b = fakeStore();
    const stopA = linkSignOut(createSharedActivity(hub.connect()), a.store);
    linkSignOut(createSharedActivity(hub.connect()), b.store);
    a.setStage("needs_2fa");
    a.setStage("signed_out"); // not from signed_in: nothing is announced
    expect(b.store.stage()).toBe("signed_in");
    a.setStage("signed_in"); // signed in again
    stopA();
    b.setStage("signed_out");
    expect(a.store.stage()).toBe("signed_in"); // tab A stopped listening
  });
});

describe("the localStorage fallback (browsers without BroadcastChannel)", () => {
  function fakeStorage() {
    const data = new Map<string, string>();
    const listeners = new Set<(e: { key: string | null; newValue: string | null }) => void>();
    return {
      storage: { setItem: (k: string, v: string) => void data.set(k, v) },
      listen: (fn: (e: { key: string | null; newValue: string | null }) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      /** Another tab wrote this key (the `storage` event never fires in the tab that wrote it). */
      fromOtherTab: (key: string | null, newValue: string | null) => listeners.forEach((fn) => fn({ key, newValue })),
      data,
    };
  }

  it("writes each message under one key, unique every time so the same message twice is still an event", () => {
    const s = fakeStorage();
    const t = createStorageTransport(s.storage, s.listen);
    t.post({ kind: "signed_out" });
    const first = s.data.get("aceva-shared-activity");
    t.post({ kind: "signed_out" });
    expect(first).toBeTruthy();
    expect(s.data.get("aceva-shared-activity")).not.toBe(first);
    expect(JSON.parse(s.data.get("aceva-shared-activity")!).message).toEqual({ kind: "signed_out" });
  });

  it("passes on what other tabs wrote and ignores other keys and broken values", () => {
    const s = fakeStorage();
    const t = createStorageTransport(s.storage, s.listen);
    const heard: SharedActivityMessage[] = [];
    const stop = t.subscribe((m) => heard.push(m));
    s.fromOtherTab("aceva-shared-activity", JSON.stringify({ n: "x", message: { kind: "input", at: 7 } }));
    s.fromOtherTab("aceva-session", JSON.stringify({ message: { kind: "signed_out" } }));
    s.fromOtherTab("aceva-shared-activity", "{not json");
    s.fromOtherTab("aceva-shared-activity", null);
    s.fromOtherTab(null, null);
    expect(heard).toEqual([{ kind: "input", at: 7 }]);
    stop();
    s.fromOtherTab("aceva-shared-activity", JSON.stringify({ n: "y", message: { kind: "signed_out" } }));
    expect(heard).toHaveLength(1);
  });

  it("a storage that refuses the write (private mode, full) does not break the tab", () => {
    const t = createStorageTransport(
      {
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      },
      () => () => undefined,
    );
    expect(() => t.post({ kind: "input", at: 1 })).not.toThrow();
  });
});
