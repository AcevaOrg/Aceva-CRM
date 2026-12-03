import { describe, expect, it } from "vitest";
import {
  accountsTable, addAccount, addBankAccount, addParty, addProject, billsTable, cleanNote, NOTE_MAX, partiesTable, periodsTable, projectsWithDetails,
  saveEntry, setAccountNotes, setBillNotes, setPartyNotes, setPeriodNotes, setProjectNotes,
} from "./store";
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

/* ------------------------------------------------------------------------------------------------------------------
 * Notes on the other finance records: the demo keeps them the way the real server does (trimmed, blank = none, 2000 max).
 * --------------------------------------------------------------------------------------------------------------- */

const NOTE = "Pays on the 10th of every month.";
const TOO_LONG = "x".repeat(NOTE_MAX + 1);

describe("the demo ledger's rule for a note", () => {
  it("trims it, and keeps none when it is blank", () => {
    expect(cleanNote(`  ${NOTE}  `)).toBe(NOTE);
    for (const blank of [undefined, "", "   ", "\t "]) expect(cleanNote(blank)).toBeUndefined();
  });

  it("keeps line breaks inside the note", () => {
    expect(cleanNote(["One", "Two"].join(String.fromCharCode(10)))).toContain(String.fromCharCode(10));
  });

  it("accepts exactly 2000 characters and refuses more, counting the text without its outer spaces", () => {
    expect(cleanNote("x".repeat(NOTE_MAX))).toHaveLength(NOTE_MAX);
    expect(cleanNote(`   ${"x".repeat(NOTE_MAX)}   `)).toHaveLength(NOTE_MAX);
    expect(() => cleanNote(TOO_LONG)).toThrow("2000");
  });
});

describe("the demo ledger keeps the note of a new record", () => {
  it("keeps a new account's note, trimmed, and none when blank", () => {
    const a = addAccount({ code: "5701", name: "Training and courses", group: "expense", currency: "PKR", notes: `  ${NOTE}  ` });
    expect(a.notes).toBe(NOTE);
    expect(accountsTable().find((x) => x.id === a.id)?.notes).toBe(NOTE);
    expect(addAccount({ code: "5702", name: "Team lunches", group: "expense", currency: "PKR", notes: "   " }).notes).toBeUndefined();
    expect(addAccount({ code: "5703", name: "Books", group: "expense", currency: "PKR" }).notes).toBeUndefined();
  });

  it("refuses a note over 2000 characters and does not add the account", () => {
    expect(() => addAccount({ code: "5704", name: "Courier", group: "expense", currency: "PKR", notes: TOO_LONG })).toThrow("2000");
    expect(accountsTable().some((x) => x.code === "5704")).toBe(false);
  });

  it("keeps a new bank account's note", () => {
    const b = addBankAccount({ code: "1150", name: "Alfalah Savings", currency: "PKR", bankName: "Bank Alfalah", accountNumber: "5566-7788", notes: `  ${NOTE}  ` });
    expect(b.notes).toBe(NOTE);
    expect(b.isBank).toBe(true);
    expect(addBankAccount({ code: "1151", name: "Alfalah Current", currency: "PKR", bankName: "Bank Alfalah", accountNumber: "5566-7799" }).notes).toBeUndefined();
  });

  it("keeps a new client or vendor's note, trimmed, and none when blank", () => {
    const p = addParty({ kind: "vendor", name: "Example Hosting Services", currency: "PKR", notes: `  ${NOTE}  ` });
    expect(p.notes).toBe(NOTE);
    expect(partiesTable().find((x) => x.id === p.id)?.notes).toBe(NOTE);
    expect(addParty({ kind: "client", name: "Example Technologies", currency: "PKR", notes: " " }).notes).toBeUndefined();
    expect(() => addParty({ kind: "client", name: "Too Wordy Ltd", currency: "PKR", notes: TOO_LONG })).toThrow("2000");
    expect(partiesTable().some((x) => x.name === "Too Wordy Ltd")).toBe(false);
  });

  it("keeps a new project's note and lists it with its code, name and note", () => {
    const p = addProject({ code: "ACME-WEB", name: "Acme website redesign", notes: `  ${NOTE}  ` });
    expect(p.name).toBe("ACME-WEB · Acme website redesign");
    const listed = projectsWithDetails().find((x) => x.id === p.id);
    expect(listed).toMatchObject({ code: "ACME-WEB", projectName: "Acme website redesign", notes: NOTE, active: true });
    expect(addProject({ code: "NO-NOTE", name: "No note here" }).notes).toBeUndefined();
    expect(() => addProject({ code: "LONG", name: "Long note", notes: TOO_LONG })).toThrow("2000");
  });

  it("lists the seeded projects with a code made from the name and no note", () => {
    const seeded = projectsWithDetails().find((x) => x.id === "prj-ops");
    expect(seeded).toMatchObject({ name: "Operations", projectName: "Operations", code: "OPERATIONS", active: true });
    expect(seeded?.notes).toBeUndefined();
  });
});

describe("the demo ledger changes and clears the note of an existing record", () => {
  it("changes a client or vendor's note, then clears it", () => {
    expect(setPartyNotes("cl-northwind", `  ${NOTE}  `).notes).toBe(NOTE);
    expect(partiesTable().find((x) => x.id === "cl-northwind")?.notes).toBe(NOTE);
    expect(setPartyNotes("cl-northwind", "Changed").notes).toBe("Changed");
    expect(setPartyNotes("cl-northwind", "   ").notes).toBeUndefined();
    expect(partiesTable().find((x) => x.id === "cl-northwind")?.notes).toBeUndefined();
  });

  it("changes a project's note, then clears it", () => {
    expect(setProjectNotes("prj-harbor", `  ${NOTE}  `).notes).toBe(NOTE);
    expect(projectsWithDetails().find((x) => x.id === "prj-harbor")?.notes).toBe(NOTE);
    expect(setProjectNotes("prj-harbor", "").notes).toBeUndefined();
    expect(projectsWithDetails().find((x) => x.id === "prj-harbor")?.notes).toBeUndefined();
  });

  it("changes an account's (or a bank account's) note, then clears it", () => {
    expect(setAccountNotes("acc-5400", `  ${NOTE}  `).notes).toBe(NOTE);
    expect(setAccountNotes("acc-1120", "Main operating account").notes).toBe("Main operating account");
    expect(setAccountNotes("acc-5400", " ").notes).toBeUndefined();
    expect(accountsTable().find((x) => x.id === "acc-5400")?.notes).toBeUndefined();
  });

  it("changes a bill's note, then clears it", () => {
    const bill = billsTable()[0];
    expect(setBillNotes(bill.id, `  ${NOTE}  `).notes).toBe(NOTE);
    expect(billsTable().find((x) => x.id === bill.id)?.notes).toBe(NOTE);
    expect(setBillNotes(bill.id, "").notes).toBeUndefined();
  });

  it("changes a month's note in every status, a closed month included, then clears it", () => {
    for (const status of ["open", "closing", "closed", "reopened"] as const) {
      const period = periodsTable().find((x) => x.status === status);
      if (!period) continue; // the demo seed may not hold a month in every status
      expect(setPeriodNotes(period.month, `  ${NOTE}  `).notes, status).toBe(NOTE);
      expect(periodsTable().find((x) => x.month === period.month)?.notes, status).toBe(NOTE);
      expect(setPeriodNotes(period.month, "   ").notes, status).toBeUndefined();
    }
    const closed = periodsTable().find((x) => x.status === "closed");
    expect(closed, "the demo seed holds a closed month").toBeDefined();
  });

  it("refuses a note over 2000 characters and keeps the old one", () => {
    setPartyNotes("cl-harbor", "Keep me");
    expect(() => setPartyNotes("cl-harbor", TOO_LONG)).toThrow("2000");
    expect(partiesTable().find((x) => x.id === "cl-harbor")?.notes).toBe("Keep me");
    setProjectNotes("prj-qasim", "Keep me too");
    expect(() => setProjectNotes("prj-qasim", TOO_LONG)).toThrow("2000");
    expect(projectsWithDetails().find((x) => x.id === "prj-qasim")?.notes).toBe("Keep me too");
  });

  it("says so when the record does not exist", () => {
    expect(() => setPartyNotes("nobody", NOTE)).toThrow();
    expect(() => setProjectNotes("nothing", NOTE)).toThrow();
    expect(() => setAccountNotes("acc-0000", NOTE)).toThrow();
    expect(() => setBillNotes("no-bill", NOTE)).toThrow();
    expect(() => setPeriodNotes("1999-01", NOTE)).toThrow();
  });
});
