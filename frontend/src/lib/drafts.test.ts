import { describe, expect, it } from "vitest";
import {
  clearAllDrafts,
  clearDraft,
  DRAFT_MAX_AGE_MS,
  draftKey,
  isUntouched,
  mergeDraft,
  parseDraft,
  pruneDrafts,
  readDraft,
  readLeftOpen,
  writeDraft,
  writeLeftOpen,
  type DraftStore,
} from "./drafts";

/** A browser storage that lives in memory. */
function memoryStore(): DraftStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get length() {
      return data.size;
    },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const NOW = Date.parse("2026-12-15T10:00:00Z");

describe("drafts", () => {
  it("keeps one draft per form and per person", () => {
    const store = memoryStore();
    writeDraft(draftKey("task-assign", "ACV-0003"), { title: "Mine" }, NOW, store);
    writeDraft(draftKey("task-assign", "ACV-0004"), { title: "Theirs" }, NOW, store);
    expect(readDraft<{ title: string }>(draftKey("task-assign", "ACV-0003"), NOW, store)?.values.title).toBe("Mine");
    expect(readDraft<{ title: string }>(draftKey("task-assign", "ACV-0004"), NOW, store)?.values.title).toBe("Theirs");
    expect(readDraft(draftKey("task-assign", "ACV-0009"), NOW, store)).toBeNull();
  });

  it("gives back what was saved, with the time it was saved", () => {
    const store = memoryStore();
    expect(writeDraft("aceva-draft:x", { a: 1 }, NOW, store)).toBe(true);
    expect(readDraft("aceva-draft:x", NOW + 1000, store)).toEqual({ values: { a: 1 }, savedAt: NOW });
  });

  it("forgets a draft older than a week", () => {
    const store = memoryStore();
    writeDraft("aceva-draft:x", { a: 1 }, NOW, store);
    expect(readDraft("aceva-draft:x", NOW + DRAFT_MAX_AGE_MS - 1, store)).not.toBeNull();
    expect(readDraft("aceva-draft:x", NOW + DRAFT_MAX_AGE_MS + 1, store)).toBeNull();
  });

  it("treats damaged text as no draft", () => {
    for (const raw of ["", "{", "null", "7", '"text"', '{"values":5,"savedAt":1}', '{"values":{},"savedAt":"yesterday"}', '{"savedAt":1}']) {
      expect(parseDraft(raw, NOW)).toBeNull();
    }
    expect(parseDraft(null, NOW)).toBeNull();
  });

  it("refuses a draft stamped in the future (a wrong clock)", () => {
    expect(parseDraft(JSON.stringify({ values: {}, savedAt: NOW + 3_600_000 }), NOW)).toBeNull();
  });

  it("removes one draft, and every draft on Sign out but nothing else", () => {
    const store = memoryStore();
    writeDraft("aceva-draft:a", {}, NOW, store);
    writeDraft("aceva-draft:b", {}, NOW, store);
    store.setItem("aceva-session", "{}");
    clearDraft("aceva-draft:a", store);
    expect([...store.data.keys()].sort()).toEqual(["aceva-draft:b", "aceva-session"]);
    clearAllDrafts(store);
    expect([...store.data.keys()]).toEqual(["aceva-session"]);
  });

  it("prunes only the drafts that are too old or damaged", () => {
    const store = memoryStore();
    writeDraft("aceva-draft:fresh", { a: 1 }, NOW, store);
    writeDraft("aceva-draft:old", { a: 1 }, NOW - DRAFT_MAX_AGE_MS - 5, store);
    store.setItem("aceva-draft:broken", "{");
    store.setItem("other", "{");
    pruneDrafts(NOW, store);
    expect([...store.data.keys()].sort()).toEqual(["aceva-draft:fresh", "other"]);
  });

  it("does not fail when the browser keeps nothing", () => {
    expect(writeDraft("aceva-draft:x", { a: 1 }, NOW, null)).toBe(false);
    expect(readDraft("aceva-draft:x", NOW, null)).toBeNull();
    expect(() => clearDraft("aceva-draft:x", null)).not.toThrow();
    expect(() => clearAllDrafts(null)).not.toThrow();
    const full: DraftStore = { ...memoryStore(), setItem: () => { throw new Error("QuotaExceededError"); } };
    expect(writeDraft("aceva-draft:x", { a: 1 }, NOW, full)).toBe(false);
  });

  it("remembers whether the sheet was open, per tab", () => {
    const tab = memoryStore();
    expect(readLeftOpen("k", tab)).toBe(false);
    writeLeftOpen("k", true, tab);
    expect(readLeftOpen("k", tab)).toBe(true);
    writeLeftOpen("k", false, tab);
    expect(readLeftOpen("k", tab)).toBe(false);
  });
});

describe("mergeDraft", () => {
  const defaults = { title: "", hours: 4, urgent: false, size: "M" };

  it("puts saved values over the starting ones, field by field", () => {
    expect(mergeDraft(defaults, { title: "Fix login", hours: 8, urgent: true, size: "L" }, { size: ["S", "M", "L"] })).toEqual({ title: "Fix login", hours: 8, urgent: true, size: "L" });
  });

  it("keeps the starting value for a value of the wrong kind or outside the allowed answers", () => {
    expect(mergeDraft(defaults, { title: 5, hours: "9", urgent: "yes", size: "XXL" }, { size: ["S", "M", "L"] })).toEqual(defaults);
    expect(mergeDraft(defaults, { hours: Number.NaN })).toEqual(defaults);
    expect(mergeDraft(defaults, { hours: Infinity })).toEqual(defaults);
  });

  it("ignores fields the form does not have, and never returns the starting object itself", () => {
    const merged = mergeDraft(defaults, { title: "x", surprise: "boo" });
    expect(merged).toEqual({ ...defaults, title: "x" });
    expect(mergeDraft(defaults, null)).toEqual(defaults);
    expect(mergeDraft(defaults, null)).not.toBe(defaults);
    expect(mergeDraft(defaults, "text")).not.toBe(defaults);
  });
});

describe("isUntouched", () => {
  it("is true while none of the listed fields differs from the start", () => {
    const base = { title: "", note: undefined as string | undefined, size: "M" };
    expect(isUntouched({ ...base, size: "L" }, base, ["title", "note"])).toBe(true);
    expect(isUntouched({ ...base, title: "x" }, base, ["title", "note"])).toBe(false);
    expect(isUntouched({ ...base, note: "" }, base, ["title", "note"])).toBe(true);
  });
});
