import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountView, BankAccountView, BillView, EntryView, FinanceProjectView, PartyView, PaymentView, PeriodView } from "@aceva/contracts";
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

/* ---------------------------------------------------------------------------------------------------------------------
 * Notes on the other finance records: accounts, bank accounts, clients and vendors, projects, bills, payments, months.
 * ------------------------------------------------------------------------------------------------------------------ */

const NOTE = "Pays on the 10th of every month.";

const accountView = (notes: string | null): AccountView => ({
  id: "acc-5400",
  code: "5400",
  name: "Hosting and cloud",
  group: "expense",
  parentId: null,
  currency: "PKR",
  isBank: false,
  isHeader: false,
  requiresOwnerApproval: false,
  isOci: false,
  statementRole: null,
  systemRole: null,
  notes,
  active: true,
  balance: "0.00",
  foreignBalance: null,
});

const bankView = (notes: string | null): BankAccountView => ({
  id: "acc-1120",
  code: "1120",
  name: "HBL Operations",
  currency: "PKR",
  bankName: "HBL",
  accountNumberMasked: "•••• 3365",
  notes,
  active: true,
  balance: "0.00",
  foreignBalance: null,
});

const partyView = (notes: string | null): PartyView => ({
  id: "p1",
  kind: "vendor",
  name: "Example Hosting Services",
  email: null,
  phone: null,
  country: null,
  address: null,
  currency: "PKR",
  notes,
  active: true,
  balance: "0.00",
});

const projectView = (notes: string | null): FinanceProjectView => ({ id: "pr1", code: "ACME-WEB", name: "Acme website redesign", notes, active: true });

const billView = (notes: string | null): BillView => ({
  id: "b1",
  number: "BILL-2026-0001",
  partyId: "p1",
  partyName: "Example Hosting Services",
  vendorRef: null,
  billDate: "2026-10-01",
  dueDate: "2026-10-31",
  currency: "PKR",
  exchangeRate: "1.000000",
  total: "500.00",
  totalBase: "500.00",
  paid: "0.00",
  open: "500.00",
  status: "unpaid",
  accountId: "acc-5400",
  accountCode: "5400",
  projectId: null,
  description: "Hosting for October",
  notes,
  entryId: null,
  entryNumber: null,
  entryStatus: null,
  receipts: [],
});

const paymentView = (notes: string | null): PaymentView => ({
  id: "pay1",
  direction: "made",
  partyId: "p1",
  partyName: "Example Hosting Services",
  bankAccountId: "acc-1120",
  bankAccountName: "HBL Operations",
  paymentDate: "2026-10-15",
  currency: "PKR",
  exchangeRate: "1.000000",
  amount: "500.00",
  method: null,
  reference: null,
  notes,
  entryId: "e1",
  entryNumber: "JE-2026-0001",
  entryStatus: "draft",
  allocations: [],
});

const periodView = (notes: string | null): PeriodView => ({
  month: "2026-10",
  status: "closed",
  checklist: [],
  closeRequestedByEmpId: null,
  closeRequestedAt: null,
  closedByEmpId: null,
  closedAt: null,
  notes,
  canApproveClose: false,
  events: [],
});

const page = <T,>(items: T[]) => ({ items, total: items.length, page: 1, pageSize: 200 });

/** A fetch that answers by "METHOD /path" (the end of the address) and keeps the requests it was given. */
function serverThatAnswers(answers: Record<string, unknown>) {
  const sent: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = new URL(String(url)).pathname;
      sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : {} });
      const key = Object.keys(answers).find((k) => k.startsWith(`${method} `) && path.endsWith(k.slice(method.length + 1)));
      if (!key) return new Response(JSON.stringify({ message: `No answer for ${method} ${path}` }), { status: 404, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify(answers[key]), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
  return sent;
}

const BLANKS = [undefined, "", "   ", "\t "];

describe("the notes the server sends on each finance record", () => {
  it("shows an account's note, and none when there is none", async () => {
    serverThatAnswers({ "GET /accounts": [accountView(NOTE), { ...accountView(null), id: "acc-5500" }], "GET /bank-accounts": [] });
    const accounts = await liveLedgerApi.accounts();
    expect(accounts[0].notes).toBe(NOTE);
    expect(accounts[1].notes).toBeUndefined();
  });

  it("shows a bank account's note (the note of its ledger account)", async () => {
    serverThatAnswers({ "GET /accounts": [{ ...accountView(NOTE), id: "acc-1120", isBank: true }], "GET /bank-accounts": [bankView(NOTE)] });
    const banks = await liveLedgerApi.bankAccounts();
    expect(banks[0].notes).toBe(NOTE);
    expect(banks[0].bankName).toBe("HBL");
  });

  it("shows a client or vendor's note", async () => {
    serverThatAnswers({ "GET /parties": page([partyView(NOTE), { ...partyView(null), id: "p2" }]) });
    const parties = await liveLedgerApi.parties();
    expect(parties[0].notes).toBe(NOTE);
    expect(parties[1].notes).toBeUndefined();
  });

  it("lists the projects with their code, name, note and state, and still names them CODE · Name for the dropdowns", async () => {
    serverThatAnswers({ "GET /finance-projects": [projectView(NOTE), { ...projectView(null), id: "pr2", code: "OPS", name: "Operations", active: false }] });
    const projects = await liveLedgerApi.projects();
    expect(projects[0]).toEqual({ id: "pr1", name: "ACME-WEB · Acme website redesign", code: "ACME-WEB", projectName: "Acme website redesign", active: true, notes: NOTE });
    expect(projects[1].notes).toBeUndefined();
    expect(projects[1].active).toBe(false);
  });

  it("shows a bill's note", async () => {
    serverThatAnswers({ "GET /bills": page([billView(NOTE), { ...billView(null), id: "b2" }]) });
    const bills = await liveLedgerApi.bills();
    expect(bills[0].notes).toBe(NOTE);
    expect(bills[1].notes).toBeUndefined();
  });

  it("shows a month's note", async () => {
    serverThatAnswers({ "GET /periods": [periodView(NOTE), { ...periodView(null), month: "2026-09" }] });
    const periods = await liveLedgerApi.periods();
    expect(periods[0].notes).toBe(NOTE);
    expect(periods[1].notes).toBeUndefined();
  });
});

describe("the note the website sends when a finance record is created", () => {
  const account = { code: "5400", name: "Hosting and cloud", group: "expense" as const, currency: "PKR" as const };
  const bank = { code: "1120", name: "HBL Operations", currency: "PKR" as const, bankName: "HBL", accountNumber: "1234-7900213365" };
  const party = { kind: "vendor" as const, name: "Example Hosting Services", currency: "PKR" as const };
  const bill = { vendorId: "p1", date: "2026-10-01T07:00:00.000Z", dueDate: "2026-10-31T07:00:00.000Z", description: "Hosting for October", categoryAccountId: "acc-5400", amount: 500 };

  it("sends the note, trimmed, with a new account", async () => {
    const sent = serverThatAnswers({ "POST /accounts": accountView(NOTE) });
    const created = await liveLedgerApi.createAccount({ ...account, notes: `  ${NOTE}  ` });
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ code: "5400", notes: NOTE });
    expect(created.notes).toBe(NOTE);
  });

  it("sends the note, trimmed, with a new bank account", async () => {
    const sent = serverThatAnswers({ "POST /bank-accounts": bankView(NOTE) });
    const created = await liveLedgerApi.createBankAccount({ ...bank, notes: `  ${NOTE}  ` });
    expect(sent[0].method).toBe("POST");
    expect(sent[0].path).toMatch(/\/bank-accounts$/);
    expect(sent[0].body).toMatchObject({ bankName: "HBL", accountNumber: "1234-7900213365", notes: NOTE });
    expect(created.notes).toBe(NOTE);
    expect(created.isBank).toBe(true);
  });

  it("sends the note, trimmed, with a new client or vendor", async () => {
    const sent = serverThatAnswers({ "POST /parties": partyView(NOTE) });
    const created = await liveLedgerApi.createParty({ ...party, notes: `  ${NOTE}  ` });
    expect(sent[0].body).toMatchObject({ kind: "vendor", name: "Example Hosting Services", notes: NOTE });
    expect(created.notes).toBe(NOTE);
  });

  it("sends the note, trimmed, with a new project, and hands the project back with its note", async () => {
    const sent = serverThatAnswers({ "POST /finance-projects": projectView(NOTE) });
    const created = await liveLedgerApi.createProject({ code: "ACME-WEB", name: "Acme website redesign", notes: `  ${NOTE}  ` });
    expect(sent[0].body).toEqual({ code: "ACME-WEB", name: "Acme website redesign", notes: NOTE });
    expect(created).toMatchObject({ id: "pr1", name: "ACME-WEB · Acme website redesign", notes: NOTE });
  });

  it("sends the note, trimmed, with a new bill", async () => {
    const sent = serverThatAnswers({ "POST /bills": billView(NOTE) });
    const created = await liveLedgerApi.createBill({ ...bill, notes: `  ${NOTE}  ` });
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ partyId: "p1", total: "500.00", notes: NOTE });
    expect(created.notes).toBe(NOTE);
  });

  it("sends the note, trimmed, with a bill payment", async () => {
    const sent = serverThatAnswers({ "GET /bills/b1": billView(null), "POST /payments": paymentView(NOTE), "GET /journal-entries/e1": view(null) });
    await liveLedgerApi.payBill("b1", 500, "acc-1120", `  ${NOTE}  `);
    const payment = sent.find((s) => s.method === "POST" && s.path.endsWith("/payments"));
    expect(payment?.body).toMatchObject({ direction: "made", partyId: "p1", bankAccountId: "acc-1120", amount: "500.00", notes: NOTE });
  });

  it("leaves the note out when it is blank, spaces, or missing (every create)", async () => {
    for (const notes of BLANKS) {
      let sent = serverThatAnswers({ "POST /accounts": accountView(null) });
      await liveLedgerApi.createAccount({ ...account, notes });
      expect("notes" in sent[0].body, `account ${JSON.stringify(notes)}`).toBe(false);

      sent = serverThatAnswers({ "POST /bank-accounts": bankView(null) });
      await liveLedgerApi.createBankAccount({ ...bank, notes });
      expect("notes" in sent[0].body, `bank account ${JSON.stringify(notes)}`).toBe(false);

      sent = serverThatAnswers({ "POST /parties": partyView(null) });
      await liveLedgerApi.createParty({ ...party, notes });
      expect("notes" in sent[0].body, `party ${JSON.stringify(notes)}`).toBe(false);

      sent = serverThatAnswers({ "POST /finance-projects": projectView(null) });
      await liveLedgerApi.createProject({ code: "ACME-WEB", name: "Acme website redesign", notes });
      expect("notes" in sent[0].body, `project ${JSON.stringify(notes)}`).toBe(false);

      sent = serverThatAnswers({ "POST /bills": billView(null) });
      await liveLedgerApi.createBill({ ...bill, notes });
      expect("notes" in sent[0].body, `bill ${JSON.stringify(notes)}`).toBe(false);

      sent = serverThatAnswers({ "GET /bills/b1": billView(null), "POST /payments": paymentView(null), "GET /journal-entries/e1": view(null) });
      await liveLedgerApi.payBill("b1", 500, "acc-1120", notes);
      const payment = sent.find((s) => s.method === "POST" && s.path.endsWith("/payments"));
      expect("notes" in (payment?.body ?? {}), `payment ${JSON.stringify(notes)}`).toBe(false);
    }
  });
});

describe("saving or clearing the note of an existing finance record", () => {
  it("saves a bill's note with PUT /bills/:id/notes, trimmed", async () => {
    const sent = serverThatAnswers({ "PUT /bills/b1/notes": billView(NOTE) });
    const saved = await liveLedgerApi.saveBillNotes("b1", `  ${NOTE}  `);
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("PUT");
    expect(sent[0].path).toMatch(/\/bills\/b1\/notes$/);
    expect(sent[0].body).toEqual({ notes: NOTE });
    expect(saved.notes).toBe(NOTE);
  });

  it("saves an account's (or a bank account's) note with PUT /accounts/:id/notes, trimmed", async () => {
    const sent = serverThatAnswers({ "PUT /accounts/acc-5400/notes": accountView(NOTE) });
    const saved = await liveLedgerApi.saveAccountNotes("acc-5400", `  ${NOTE}  `);
    expect(sent[0].method).toBe("PUT");
    expect(sent[0].path).toMatch(/\/accounts\/acc-5400\/notes$/);
    expect(sent[0].body).toEqual({ notes: NOTE });
    expect(saved.notes).toBe(NOTE);
  });

  it("saves a month's note with PUT /periods/:month/notes, trimmed (also for a closed month)", async () => {
    const sent = serverThatAnswers({ "PUT /periods/2026-10/notes": periodView(NOTE) });
    const saved = await liveLedgerApi.savePeriodNotes("2026-10", `  ${NOTE}  `);
    expect(sent[0].method).toBe("PUT");
    expect(sent[0].path).toMatch(/\/periods\/2026-10\/notes$/);
    expect(sent[0].body).toEqual({ notes: NOTE });
    expect(saved.notes).toBe(NOTE);
    expect(saved.status).toBe("closed");
  });

  it("clears a note by sending a blank one (never by leaving it out)", async () => {
    for (const notes of ["", "   ", "\t "]) {
      let sent = serverThatAnswers({ "PUT /bills/b1/notes": billView(null) });
      const bill = await liveLedgerApi.saveBillNotes("b1", notes);
      expect(sent[0].body, `bill ${JSON.stringify(notes)}`).toEqual({ notes: "" });
      expect(bill.notes).toBeUndefined();

      sent = serverThatAnswers({ "PUT /accounts/acc-5400/notes": accountView(null) });
      expect((await liveLedgerApi.saveAccountNotes("acc-5400", notes)).notes).toBeUndefined();
      expect(sent[0].body, `account ${JSON.stringify(notes)}`).toEqual({ notes: "" });

      sent = serverThatAnswers({ "PUT /periods/2026-10/notes": periodView(null) });
      expect((await liveLedgerApi.savePeriodNotes("2026-10", notes)).notes).toBeUndefined();
      expect(sent[0].body, `month ${JSON.stringify(notes)}`).toEqual({ notes: "" });
    }
  });

  it("changes a client or vendor's note with PATCH /parties/:id: the text is trimmed, blank clears it, no text leaves it alone", async () => {
    let sent = serverThatAnswers({ "PATCH /parties/p1": partyView(NOTE) });
    const saved = await liveLedgerApi.updateParty("p1", { notes: `  ${NOTE}  ` });
    expect(sent[0].method).toBe("PATCH");
    expect(sent[0].path).toMatch(/\/parties\/p1$/);
    expect(sent[0].body).toEqual({ notes: NOTE });
    expect(saved.notes).toBe(NOTE);

    sent = serverThatAnswers({ "PATCH /parties/p1": partyView(null) });
    expect((await liveLedgerApi.updateParty("p1", { notes: "   " })).notes).toBeUndefined();
    expect(sent[0].body).toEqual({ notes: "" });

    sent = serverThatAnswers({ "PATCH /parties/p1": partyView(NOTE) });
    await liveLedgerApi.updateParty("p1", {});
    expect("notes" in sent[0].body).toBe(false);
  });

  it("changes a project's note with PATCH /finance-projects/:id: the text is trimmed, blank clears it, no text leaves it alone", async () => {
    let sent = serverThatAnswers({ "PATCH /finance-projects/pr1": projectView(NOTE) });
    const saved = await liveLedgerApi.updateProject("pr1", { notes: `  ${NOTE}  ` });
    expect(sent[0].method).toBe("PATCH");
    expect(sent[0].path).toMatch(/\/finance-projects\/pr1$/);
    expect(sent[0].body).toEqual({ notes: NOTE });
    expect(saved).toMatchObject({ id: "pr1", name: "ACME-WEB · Acme website redesign", notes: NOTE });

    sent = serverThatAnswers({ "PATCH /finance-projects/pr1": projectView(null) });
    expect((await liveLedgerApi.updateProject("pr1", { notes: "" })).notes).toBeUndefined();
    expect(sent[0].body).toEqual({ notes: "" });

    sent = serverThatAnswers({ "PATCH /finance-projects/pr1": projectView(NOTE) });
    await liveLedgerApi.updateProject("pr1", {});
    expect("notes" in sent[0].body).toBe(false);
  });
});
