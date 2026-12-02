import { describe, expect, it } from "vitest";
import { saveEntry } from "./store";
import type { NewEntryInput } from "./types";

/** The demo (mock) ledger keeps the entry's Notes the same way the real one does. */

const lines: NewEntryInput["lines"] = [
  { accountId: "a-debit", debit: "100.00", credit: "0.00", baseDebit: "100.00", baseCredit: "0.00" },
  { accountId: "a-credit", debit: "0.00", credit: "100.00", baseDebit: "0.00", baseCredit: "100.00" },
];
const base = (extra: Partial<NewEntryInput> = {}): NewEntryInput => ({ date: new Date().toISOString(), description: "Demo entry", currency: "PKR", exchangeRate: "1", lines, submit: false, ...extra });

describe("the demo ledger keeps an entry's note", () => {
  it("saves the note trimmed, and none when it is blank", () => {
    expect(saveEntry(base({ notes: "  Prepaid for a year  " }), "ACV-0010").notes).toBe("Prepaid for a year");
    expect(saveEntry(base({ notes: "   " }), "ACV-0010").notes).toBeUndefined();
    expect(saveEntry(base(), "ACV-0010").notes).toBeUndefined();
  });

  it("changes the note when a draft is edited, and clears it when the edit has none", () => {
    const draft = saveEntry(base({ notes: "First" }), "ACV-0010");
    expect(saveEntry(base({ draftId: draft.id, notes: "Second" }), "ACV-0010").notes).toBe("Second");
    expect(saveEntry(base({ draftId: draft.id }), "ACV-0010").notes).toBeUndefined();
  });
});
