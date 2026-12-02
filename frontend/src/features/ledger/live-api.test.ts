import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntryView } from "@aceva/contracts";
import { liveLedgerApi, mapEntry } from "./live-api";
import type { NewEntryInput } from "./types";

/** What the website shows and sends for the journal entry Notes box (live mode). */

const ACCOUNT_A = "3f0f8e1c-5b7a-4c1e-9a52-0a1b2c3d4e5f";
const ACCOUNT_B = "7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

function view(notes: string | null): EntryView {
  return {
    id: "e1",
    number: "JE-2026-0001",
    date: "2026-10-15",
    description: "Hosting",
    notes,
    source: "manual",
    sourceRef: null,
    purpose: null,
    projectId: null,
    projectCode: null,
    currency: "PKR",
    exchangeRate: "1.000000",
    total: "100.00",
    totalBase: "100.00",
    status: "draft",
    requiredLevel: null,
    requiredApproverLabel: null,
    needsStepUp: false,
    canApprove: false,
    makerEmpId: "ACV-0010",
    makerName: "Finance Officer",
    createdAt: "2026-10-15T05:00:00.000Z",
    submittedAt: null,
    approvedByEmpId: null,
    postedAt: null,
    rejectedByEmpId: null,
    rejectedReason: null,
    reversalOfId: null,
    reversalOfNumber: null,
    reversedById: null,
    reversedByNumber: null,
    lines: [],
    events: [],
    receipts: [],
  };
}

const input = (extra: Partial<NewEntryInput> = {}): NewEntryInput => ({
  date: "2026-10-15T07:00:00.000Z",
  description: "Hosting",
  currency: "PKR",
  exchangeRate: "1",
  lines: [
    { accountId: ACCOUNT_A, debit: "100.00", credit: "0.00", baseDebit: "100.00", baseCredit: "0.00" },
    { accountId: ACCOUNT_B, debit: "0.00", credit: "100.00", baseDebit: "0.00", baseCredit: "100.00" },
  ],
  submit: false,
  ...extra,
});

/** A fetch that answers with an entry and keeps the requests it was given. */
function serverThatEchoes(answerNotes: string | null = null) {
  const sent: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ method: init?.method ?? "GET", url: String(url), body: init?.body ? JSON.parse(String(init.body)) : {} });
      return new Response(JSON.stringify(view(answerNotes)), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
  return sent;
}

afterEach(() => vi.unstubAllGlobals());

describe("the note on an entry the server sends", () => {
  it("shows the note", () => {
    expect(mapEntry(view("Hosting is prepaid for 12 months.")).notes).toBe("Hosting is prepaid for 12 months.");
  });

  it("shows no note (not an empty one) when there is none", () => {
    expect(mapEntry(view(null)).notes).toBeUndefined();
  });

  it("keeps line breaks", () => {
    expect(mapEntry(view(["One", "Two"].join(String.fromCharCode(10)))).notes).toContain(String.fromCharCode(10));
  });
});

describe("the note the website sends when an entry is saved", () => {
  it("sends the note, trimmed, when a new entry is created", async () => {
    const sent = serverThatEchoes("Prepaid");
    const saved = await liveLedgerApi.saveEntry(input({ notes: "  Prepaid  " }));
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].url).toContain("/journal-entries");
    expect(sent[0].body.notes).toBe("Prepaid");
    expect(saved.notes).toBe("Prepaid");
  });

  it("leaves the note out when it is blank, spaces, or missing", async () => {
    for (const notes of [undefined, "", "   ", "\t "]) {
      const sent = serverThatEchoes();
      await liveLedgerApi.saveEntry(input({ notes }));
      expect("notes" in sent[0].body, JSON.stringify(notes)).toBe(false);
    }
  });

  it("sends the note on an edit of a draft, and leaves it out to clear it (an edit replaces the whole draft)", async () => {
    const withNote = serverThatEchoes("Changed");
    await liveLedgerApi.saveEntry(input({ draftId: "e1", notes: "Changed" }));
    expect(withNote[0].method).toBe("PATCH");
    expect(withNote[0].url).toContain("/journal-entries/e1");
    expect(withNote[0].body.notes).toBe("Changed");

    const cleared = serverThatEchoes();
    await liveLedgerApi.saveEntry(input({ draftId: "e1", notes: "" }));
    expect(cleared[0].method).toBe("PATCH");
    expect("notes" in cleared[0].body).toBe(false);
  });

  it("sends the note together with the submit step when the entry is sent for approval", async () => {
    const sent = serverThatEchoes("Straight to approval");
    await liveLedgerApi.saveEntry(input({ notes: "Straight to approval", submit: true }));
    expect(sent[0].body).toMatchObject({ notes: "Straight to approval", submit: true });
  });
});
