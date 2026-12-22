/**
 * Module 9 against the REAL API (NEXT_PUBLIC_LIVE_MODULES contains m9). Same function names and result shapes as the mock
 * in api.ts, so the screens keep working. The server decides everything (approval tier, who may approve, totals, paid /
 * unpaid status, the close checklist); these functions only translate between the API and the shapes the screens use.
 * Money stays a decimal string from the server.
 */
import type {
  AccountView, BankAccountView, BillView, EntryView, ExchangeRateView, InvoiceView, Page, PartyView, PaymentView, PeriodView,
  FinanceProjectView, FinancialStatementRole, ReconciliationView, RevaluationPreviewView, SheetCorrectionResultView, StatementImportResult, StatementLineView,
} from "@aceva/contracts";
import { http } from "@/lib/api/http";
import { ApiError } from "@/lib/api/mock";
import type { ApprovalStep, Attachment, Currency } from "@/types";
import type { mockLedgerApi } from "./api";
import type {
  Account, AccountGroup, AccountKind, ApprovalLimit, BankStatementLine, Bill, EntryEvent, EntryListParams, ExchangeRate, FinancePeriod, FinanceProject,
  JournalEntry, LedgerCashLine, NewEntryInput, Party, ReceivableDoc, RevaluationPreview,
} from "./types";
import { pkCalendarDay } from "@/lib/dates";

type Api = Omit<typeof mockLedgerApi, "revealBankNumber" | "createRate">;

const PKR = (amount: string) => ({ amount, currency: "PKR" as Currency });
const in2 = (n: number) => n.toFixed(2); // form input (a number the person typed) to the API's decimal string
const positive = (s: string | undefined) => !!s && Number(s) > 0;

const KIND_BY_ROLE: Record<string, AccountKind> = {
  accounts_receivable: "receivable",
  accounts_payable: "payable",
  salary_payable: "salary_payable",
  tax_payable: "tax_payable",
  payroll_deductions: "accrued",
  employee_advances: "prepayment",
  salary_expense: "expense",
  fx_gain_loss: "fx",
};

function kindOf(a: AccountView): AccountKind | undefined {
  if (a.systemRole && KIND_BY_ROLE[a.systemRole]) return KIND_BY_ROLE[a.systemRole];
  if (a.isBank) return "cash";
  if (a.requiresOwnerApproval) return a.group === "equity" ? "share_capital" : "loan";
  if (a.group === "income") return "revenue";
  if (a.group === "expense") return "expense";
  return undefined;
}

function mapAccount(a: AccountView, bank?: BankAccountView): Account {
  return {
    id: a.id,
    code: a.code,
    name: a.name,
    group: a.group,
    kind: kindOf(a),
    parentId: a.parentId ?? undefined,
    isHeader: a.isHeader,
    currency: a.currency,
    isBank: a.isBank,
    // Never the number: the masked form only. The full number comes from the logged reveal (revealBankNumber).
    bankAccountNumber: bank?.accountNumberMasked ?? undefined,
    bankName: bank?.bankName ?? undefined,
    notes: a.notes ?? undefined,
    active: a.active,
    balance: PKR(a.balance),
    foreignBalance: a.foreignBalance ? { amount: a.foreignBalance, currency: "USD" } : undefined,
    // Module 10: null = "not mapped yet" (the statements warn about it); the server always sends the field.
    statementRole: a.statementRole,
    isOci: a.isOci,
  };
}

const EVENT_ACTION: Record<string, EntryEvent["action"]> = {
  created: "created",
  edited: "edited",
  submitted: "submitted",
  approved: "approved",
  rejected: "rejected",
  finalized: "finalized",
  posted: "posted",
  reversal_created: "reversed",
  reopened: "reopened",
};

function chainOf(e: EntryView): ApprovalStep[] {
  const decided = e.status === "posted" || e.status === "reversed";
  const prepared: ApprovalStep = { label: "Prepared", empId: e.makerEmpId, state: "done", at: e.submittedAt ?? e.createdAt };
  // An ordinary entry finalized by the person who prepared it: there is no approval step.
  if (e.finalizedByEmpId) return [prepared, { label: "Finalized", empId: e.finalizedByEmpId, state: "done", at: e.postedAt ?? undefined }];
  return [
    prepared,
    {
      label: e.requiredApproverLabel ? `${e.requiredApproverLabel} approval` : "Approval",
      empId: e.approvedByEmpId ?? e.rejectedByEmpId ?? undefined,
      state: decided ? "done" : e.status === "rejected" ? "rejected" : e.status === "pending_approval" ? "waiting" : "pending",
      at: e.postedAt ?? undefined,
      note: e.rejectedReason ?? undefined,
    },
  ];
}

export function mapEntry(e: EntryView): JournalEntry {
  return {
    id: e.id,
    number: e.number,
    date: e.date,
    description: e.description,
    notes: e.notes ?? undefined,
    source: e.source,
    projectId: e.projectId ?? undefined,
    currency: e.currency,
    exchangeRate: e.exchangeRate,
    lines: e.lines.map((l) => ({
      id: l.id,
      accountId: l.accountId,
      description: l.description ?? undefined,
      debit: l.debit,
      credit: l.credit,
      baseDebit: l.baseDebit,
      baseCredit: l.baseCredit,
      partyId: l.partyId ?? undefined,
      empId: l.empId ?? undefined,
      accountType: l.accountType,
    })),
    total: { amount: e.total, currency: e.currency },
    baseTotal: PKR(e.totalBase),
    status: e.status === "rejected" ? "draft" : e.status,
    rejected: e.status === "rejected",
    // The server decides who approves: these mock-era flags stay off in live mode.
    approverEmpId: undefined,
    ceoNotified: false,
    blocked: false,
    createdBy: e.makerEmpId,
    createdAt: e.createdAt,
    postedAt: e.postedAt ?? undefined,
    chain: chainOf(e),
    reversalOf: e.reversalOfId ?? undefined,
    reversedBy: e.reversedById ?? undefined,
    correctedBy: e.correctedByNumber ?? undefined,
    attachments: e.receipts.map((r) => ({ id: r.id, fileName: r.fileName, sizeBytes: r.sizeBytes, mimeType: r.mimeType, uploadedAt: r.uploadedAt, uploadedBy: "" })),
    history: e.events.map((ev) => ({ at: ev.at, by: ev.byEmpId ?? "system", action: EVENT_ACTION[ev.action] ?? "edited", note: ev.note ?? undefined })),
    rejectionNote: e.rejectedReason ?? undefined,
    requiredLevel: e.requiredLevel,
    requiredApproverLabel: e.requiredApproverLabel,
    canApprove: e.canApprove,
    needsStepUp: e.needsStepUp,
    makerName: e.makerName,
  };
}

const mapParty = (p: PartyView): Party => ({
  id: p.id,
  kind: p.kind,
  name: p.name,
  email: p.email ?? undefined,
  country: p.country ?? undefined,
  currency: p.currency,
  balance: PKR(p.balance),
  notes: p.notes ?? undefined,
});

/** `name` is what the dropdowns show ("CODE · Name"); the Projects tab uses the other fields. */
export const mapProject = (p: FinanceProjectView): FinanceProject => ({ id: p.id, name: `${p.code} · ${p.name}`, code: p.code, projectName: p.name, active: p.active, notes: p.notes ?? undefined });

/** A bank account the server just created (the ledger account behind it is an asset, kind "cash"). */
const mapBankAccount = (b: BankAccountView): Account => ({
  id: b.id,
  code: b.code,
  name: b.name,
  group: "asset",
  kind: "cash",
  currency: b.currency,
  isBank: true,
  bankAccountNumber: b.accountNumberMasked ?? undefined,
  bankName: b.bankName ?? undefined,
  notes: b.notes ?? undefined,
  active: b.active,
  balance: PKR(b.balance),
  foreignBalance: b.foreignBalance ? { amount: b.foreignBalance, currency: "USD" } : undefined,
});

const times = (a: string, rate: string) => (Number(a) * Number(rate)).toFixed(2); // display only (the server keeps the exact amounts)

const mapInvoice = (i: InvoiceView): ReceivableDoc => ({
  id: i.id,
  number: i.number,
  clientId: i.partyId,
  date: i.issueDate,
  dueDate: i.dueDate,
  total: { amount: i.total, currency: i.currency },
  paid: { amount: i.paid, currency: i.currency },
  baseTotal: PKR(i.totalBase),
  basePaid: PKR(times(i.paid, i.exchangeRate)),
  status: i.status,
  entryId: i.entryId ?? undefined,
  projectId: i.projectId ?? undefined,
});

const mapBill = (b: BillView): Bill => ({
  id: b.id,
  number: b.number,
  vendorId: b.partyId,
  date: b.billDate,
  dueDate: b.dueDate,
  description: b.description,
  categoryAccountId: b.accountId ?? "",
  total: { amount: b.total, currency: b.currency },
  paid: { amount: b.paid, currency: b.currency },
  status: b.status,
  receipt: b.receipts[0] ? { id: b.receipts[0].id, fileName: b.receipts[0].fileName, sizeBytes: b.receipts[0].sizeBytes, mimeType: b.receipts[0].mimeType, uploadedAt: b.receipts[0].uploadedAt, uploadedBy: "" } : undefined,
  entryId: b.entryId ?? undefined,
  notes: b.notes ?? undefined,
});

function mapPeriod(p: PeriodView): FinancePeriod {
  const reopen = [...p.events].reverse().find((e) => e.action === "reopened" || e.action === "close_rejected");
  return {
    month: p.month,
    status: p.status,
    checklist: p.checklist.map((c) => ({ key: c.key, label: c.label, done: c.done, detail: c.detail })),
    closedBy: p.closeRequestedByEmpId ?? undefined,
    closedAt: p.closeRequestedAt ?? undefined,
    approvedBy: p.closedByEmpId ?? undefined,
    approvedAt: p.closedAt ?? undefined,
    reopenReason: reopen?.reason ? `${reopen.reason} (${reopen.action === "reopened" ? "reopened" : "close sent back"} by ${reopen.byEmpId})` : undefined,
    canApproveClose: p.canApproveClose,
    notes: p.notes ?? undefined,
  };
}

const keyOf = (entryId: string, journalLineId: string) => `${entryId}:${journalLineId}`;

function mapStatementLine(bankAccountId: string, s: StatementLineView): BankStatementLine {
  return {
    id: s.id,
    bankAccountId,
    date: s.date,
    description: s.description,
    amount: s.amount,
    matchedLineKey: s.matchedEntryId && s.matchedJournalLineId ? keyOf(s.matchedEntryId, s.matchedJournalLineId) : undefined,
    // Only an unambiguous suggestion is shown as "suggested".
    suggestion: s.suggestions.length === 1 ? keyOf(s.suggestions[0].entryId, s.suggestions[0].journalLineId) : undefined,
  };
}


/** Receipt files chosen in the bill and entry forms, kept until the record is saved (the forms only hold a description). */
const pendingReceipts = new Map<string, File>();
export function stashReceiptFile(attachmentId: string, file: File) {
  pendingReceipts.set(attachmentId, file);
}

/** Sends the chosen files to a saved record. The record stays when a file is refused: the reasons come back instead. */
async function sendReceipts(path: string, attachments: Attachment[]): Promise<{ sent: number; failed: string[] }> {
  let sent = 0;
  const failed: string[] = [];
  for (const a of attachments) {
    const file = pendingReceipts.get(a.id);
    if (!file) continue; // already on the server
    const form = new FormData();
    form.append("file", file, file.name);
    try {
      await http.upload(path, form);
      sent++;
    } catch (error) {
      failed.push(`${a.fileName}: ${error instanceof Error ? error.message : "it could not be added."}`);
    }
    pendingReceipts.delete(a.id);
  }
  return { sent, failed };
}

async function allEntries(params: Record<string, string | number | undefined>): Promise<JournalEntry[]> {
  const page = await http.get<Page<EntryView>>("/journal-entries", { pageSize: 200, ...params });
  return page.items.map(mapEntry);
}

const entryLines = (lines: NewEntryInput["lines"]) =>
  lines
    .filter((l) => positive(l.debit) || positive(l.credit))
    .map((l) => ({
      accountId: l.accountId,
      description: l.description || undefined,
      ...(positive(l.debit) ? { debit: Number(l.debit).toFixed(2) } : { credit: Number(l.credit).toFixed(2) }),
      partyId: l.partyId || undefined,
      empId: l.empId || undefined,
      accountType: l.accountType || undefined,
    }));

async function bankAccounts(): Promise<Account[]> {
  const [accounts, banks] = await Promise.all([http.get<AccountView[]>("/accounts"), http.get<BankAccountView[]>("/bank-accounts")]);
  const byId = new Map(banks.map((b) => [b.id, b]));
  return accounts.filter((a) => a.isBank).map((a) => mapAccount(a, byId.get(a.id)));
}

export const liveLedgerApi: Api & {
  revealBankNumber: (accountId: string) => Promise<string>;
  createRate: (date: string, rate: string) => Promise<ExchangeRateView>;
} = {
  /** GET /accounts (+ GET /bank-accounts for the masked numbers) */
  accounts: async () => {
    const [accounts, banks] = await Promise.all([http.get<AccountView[]>("/accounts"), http.get<BankAccountView[]>("/bank-accounts")]);
    const byId = new Map(banks.map((b) => [b.id, b]));
    return accounts.map((a) => mapAccount(a, byId.get(a.id)));
  },

  /** POST /accounts (Module 10: with the statement role and the OCI flag; the server answers 400 role_group_mismatch or oci_equity_only) */
  createAccount: async (input: { code: string; name: string; group: AccountGroup; parentId?: string; currency: Currency; notes?: string; statementRole?: FinancialStatementRole | null; isOci?: boolean }) =>
    mapAccount(await http.post<AccountView>("/accounts", { ...input, notes: input.notes?.trim() || undefined })),

  /** POST /bank-accounts */
  createBankAccount: async (input: { code: string; name: string; currency: Currency; bankName: string; accountNumber: string; notes?: string }) =>
    mapBankAccount(await http.post<BankAccountView>("/bank-accounts", { ...input, notes: input.notes?.trim() || undefined })),

  /** PUT /accounts/:id/notes { notes } (also for a bank account: its note is the ledger account's note); blank clears it */
  saveAccountNotes: async (accountId: string, notes: string) => mapAccount(await http.put<AccountView>(`/accounts/${accountId}/notes`, { notes: notes.trim() })),

  /** PATCH /accounts/:id { statementRole, isOci, reason } (400 role_group_mismatch, bank_role_must_be_cash, oci_equity_only; 409 mapping_locked) */
  updateAccount: async (id: string, input: { statementRole?: FinancialStatementRole | null; isOci?: boolean; reason: string }) =>
    mapAccount(await http.patch<AccountView>(`/accounts/${id}`, input)),


  /** GET /journal-entries?status&month&source */
  entries: (params: EntryListParams = {}) => allEntries({ status: params.status, month: params.month, source: params.source }),

  /** GET /journal-entries/:id */
  entry: async (id: string) => mapEntry(await http.get<EntryView>(`/journal-entries/${id}`)),

  /** POST /journal-entries (PATCH + submit for a draft), then POST /receipts/journal-entries/:id for each chosen file */
  saveEntry: async (input: NewEntryInput) => {
    const body = {
      date: input.date.slice(0, 10),
      description: input.description,
      // Editing a draft replaces the whole entry, so leaving the note out clears it.
      notes: input.notes?.trim() || undefined,
      projectId: input.projectId || undefined,
      currency: input.currency,
      exchangeRate: input.currency === "USD" && positive(input.exchangeRate) ? input.exchangeRate : undefined,
      lines: entryLines(input.lines),
    };
    let saved: EntryView;
    if (input.draftId) {
      saved = await http.patch<EntryView>(`/journal-entries/${input.draftId}`, body);
      if (input.submit) saved = await http.post<EntryView>(`/journal-entries/${saved.id}/submit`);
    } else saved = await http.post<EntryView>("/journal-entries", { ...body, submit: input.submit, links: input.links?.length ? input.links : undefined, confirmDuplicate: input.confirmDuplicate || undefined });
    const { sent, failed } = await sendReceipts(`/receipts/journal-entries/${saved.id}`, input.attachments ?? []);
    if (sent) saved = await http.get<EntryView>(`/journal-entries/${saved.id}`);
    return failed.length ? { ...mapEntry(saved), filesNotSaved: failed } : mapEntry(saved);
  },

  /** POST /journal-entries/:id/submit */
  submit: async (id: string) => {
    await http.post<EntryView>(`/journal-entries/${id}/submit`);
  },

  /** POST /journal-entries/:id/approve (the server checks the tier, maker-checker and "confirm again") */
  approve: async (id: string) => {
    await http.post<EntryView>(`/journal-entries/${id}/approve`, {});
  },

  /** POST /journal-entries/:id/reject { reason } */
  reject: async (id: string, reason: string) => {
    await http.post<EntryView>(`/journal-entries/${id}/reject`, { reason });
  },

  /** POST /journal-entries/:id/reverse { reason } → reversing draft */
  reverse: async (id: string, reason: string) => mapEntry(await http.post<EntryView>(`/journal-entries/${id}/reverse`, { reason })),

  /**
   * POST /journal-entries/:id/correction { reason?, submit, edits: [{ lineId, description | debit | credit }] } (Module 11): ONE call and one
   * transaction on the server makes the reversing draft and the corrected copy (dated today, linked to the original), and with `submit`
   * sends both for approval. The amount is in the ENTRY currency (USD for a USD row). The server answers 409 for a row that is not
   * correctable (made by the system, already reversed or corrected, closed month); its sentence is shown as it is.
   */
  correction: async (entryId: string, lineId: string, field: "description" | "debit" | "credit", value: string, opts?: { reason?: string; submit?: boolean }) => {
    const reason = opts?.reason?.trim();
    const r = await http.post<SheetCorrectionResultView>(`/journal-entries/${entryId}/correction`, {
      ...(reason ? { reason } : {}),
      submit: !!opts?.submit,
      edits: [{ lineId, [field]: value }],
    });
    return { reversal: mapEntry(r.reversal), corrected: mapEntry(r.corrected) };
  },

  /** GET /parties?kind */
  parties: async (kind?: Party["kind"]) => (await http.get<Page<PartyView>>("/parties", { kind, pageSize: 200 })).items.map(mapParty),

  /** POST /parties */
  createParty: async (input: Omit<Party, "id" | "balance">) =>
    mapParty(
      await http.post<PartyView>("/parties", {
        kind: input.kind,
        name: input.name,
        email: input.email || undefined,
        country: input.country || undefined,
        currency: input.currency,
        notes: input.notes?.trim() || undefined,
      }),
    ),

  /** PATCH /parties/:id { notes }: left out = unchanged, blank = clears the note */
  updateParty: async (id: string, input: { notes?: string }) =>
    mapParty(await http.patch<PartyView>(`/parties/${id}`, input.notes === undefined ? {} : { notes: input.notes.trim() })),

  /** POST /finance-projects */
  createProject: async (input: { code: string; name: string; notes?: string }): Promise<FinanceProject> =>
    mapProject(await http.post<FinanceProjectView>("/finance-projects", { code: input.code, name: input.name, notes: input.notes?.trim() || undefined })),

  /** PATCH /finance-projects/:id { notes }: left out = unchanged, blank = clears the note */
  updateProject: async (id: string, input: { notes?: string }) =>
    mapProject(await http.patch<FinanceProjectView>(`/finance-projects/${id}`, input.notes === undefined ? {} : { notes: input.notes.trim() })),

  /** GET /journal-entries?partyId */
  partyEntries: (partyId: string) => allEntries({ partyId, pageSize: 12 }),

  /** GET /invoices */
  receivables: async () => (await http.get<Page<InvoiceView>>("/invoices", { pageSize: 200 })).items.map(mapInvoice),

  /** GET /bills */
  bills: async () => (await http.get<Page<BillView>>("/bills", { pageSize: 200 })).items.map(mapBill),

  /** POST /bills, then POST /bills/:id/receipt with the chosen file */
  createBill: async (input: { vendorId: string; date: string; dueDate: string; description: string; categoryAccountId: string; amount: number; notes?: string; receipt?: Attachment }) => {
    let bill = await http.post<BillView>("/bills", {
      partyId: input.vendorId,
      billDate: input.date.slice(0, 10),
      dueDate: input.dueDate.slice(0, 10),
      accountId: input.categoryAccountId,
      description: input.description,
      notes: input.notes?.trim() || undefined,
      total: in2(input.amount),
    });
    const { sent, failed } = await sendReceipts(`/bills/${bill.id}/receipt`, input.receipt ? [input.receipt] : []);
    if (sent) bill = await http.get<BillView>(`/bills/${bill.id}`);
    return failed.length ? { ...mapBill(bill), filesNotSaved: failed } : mapBill(bill);
  },

  /** PUT /bills/:id/notes { notes }; blank clears it */
  saveBillNotes: async (billId: string, notes: string) => mapBill(await http.put<BillView>(`/bills/${billId}/notes`, { notes: notes.trim() })),

  /** POST /payments (made, allocated to the bill) */
  payBill: async (billId: string, amount: number, bankAccountId: string, notes?: string) => {
    const bill = await http.get<BillView>(`/bills/${billId}`);
    const today = pkCalendarDay(); // the Pakistan calendar date (the UTC date was the day before until 5 AM)
    const pay = await http.post<PaymentView>("/payments", {
      direction: "made",
      partyId: bill.partyId,
      bankAccountId,
      paymentDate: today,
      amount: in2(amount),
      notes: notes?.trim() || undefined,
      allocations: [{ billId, amount: in2(amount) }],
    });
    return mapEntry(await http.get<EntryView>(`/journal-entries/${pay.entryId}`));
  },

  /** GET /bank-accounts */
  bankAccounts,

  /** GET /transfers */
  transfers: async () => (await http.get<Page<EntryView>>("/transfers", { pageSize: 200 })).items.map(mapEntry),

  /** POST /transfers (the entry goes for approval) */
  createTransfer: async (input: { fromId: string; toId: string; amount: number; currency: Currency; rate: string; date: string; note: string }) => {
    const banks = await bankAccounts();
    const from = banks.find((b) => b.id === input.fromId);
    const to = banks.find((b) => b.id === input.toId);
    if (!from || !to) throw new ApiError("validation", "Choose two bank accounts.");
    const body: Record<string, unknown> = { fromAccountId: from.id, toAccountId: to.id, date: input.date.slice(0, 10), description: input.note || undefined };
    if (from.currency === to.currency) {
      body.amount = in2(input.amount);
      if (from.currency === "USD" && positive(input.rate)) body.exchangeRate = input.rate;
    } else {
      // The form takes one amount (in `currency`) and the rate; the server records both sides exactly.
      const rate = Number(input.rate);
      if (!(rate > 0)) throw new ApiError("validation", "Enter the exchange rate.");
      const other = input.currency === "USD" ? input.amount * rate : input.amount / rate;
      body.amount = in2(from.currency === input.currency ? input.amount : other);
      body.toAmount = in2(to.currency === input.currency ? input.amount : other);
    }
    return mapEntry(await http.post<EntryView>("/transfers", body));
  },

  /** GET /bank-statements?bankAccountId&month */
  reconciliation: async (bankAccountId: string, month: string) => {
    const v = await http.get<ReconciliationView>("/bank-statements", { bankAccountId, month });
    const matched = new Set(v.ledger.filter((l) => l.matched).map((l) => l.journalLineId));
    return {
      statement: v.statement.map((s) => mapStatementLine(bankAccountId, s)),
      ledger: v.ledger.map(
        (l): LedgerCashLine => ({ key: keyOf(l.entryId, l.journalLineId), entryId: l.entryId, entryNumber: l.entryNumber, date: l.date, description: l.description, amount: l.amount, matched: matched.has(l.journalLineId) }),
      ),
    };
  },

  /** POST /bank-statements (the CSV is rebuilt from the rows the screen read; the server validates every row again) */
  importStatement: async (bankAccountId: string, rows: { date: string; description: string; amount: number }[]) => {
    const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const csv = ["date,description,amount", ...rows.map((r) => [r.date.slice(0, 10), esc(r.description), in2(r.amount)].join(","))].join("\r\n");
    const form = new FormData();
    form.append("bankAccountId", bankAccountId);
    form.append("file", new Blob([csv], { type: "text/csv" }), "statement.csv");
    return (await http.upload<StatementImportResult>("/bank-statements", form)).lineCount;
  },

  /** POST /bank-statements/lines/:id/match { journalLineId } (null = unmatch) */
  match: async (statementLineId: string, lineKey: string | null) => {
    if (!lineKey) await http.post(`/bank-statements/lines/${statementLineId}/unmatch`);
    else await http.post(`/bank-statements/lines/${statementLineId}/match`, { journalLineId: lineKey.split(":")[1] });
  },

  /** POST /bank-statements/auto-match */
  acceptSuggestions: async (bankAccountId: string, month: string) => (await http.post<{ matched: number }>("/bank-statements/auto-match", { bankAccountId, month })).matched,

  /** POST /bank-statements/lines/:id/create-entry (missing in ledger → entry for approval) */
  entryFromStatement: async (statementLineId: string, counterAccountId: string) =>
    mapEntry(await http.post<EntryView>(`/bank-statements/lines/${statementLineId}/create-entry`, { counterAccountId, submit: true })),

  /** GET /periods (with the live close checklist) */
  periods: async () => (await http.get<PeriodView[]>("/periods")).map(mapPeriod),

  /** GET /periods/:month/revaluation?rate */
  revaluationPreview: async (month: string, rate?: number): Promise<RevaluationPreview> => {
    const p = await http.get<RevaluationPreviewView>(`/periods/${month}/revaluation`, { rate: rate ? String(rate) : undefined });
    return { month: p.month, rate: p.rate, rows: p.rows.map((r) => ({ accountId: r.accountId, foreign: r.foreign, bookBase: r.bookBase, revaluedBase: r.revaluedBase, difference: r.difference })), total: p.total };
  },

  /** POST /periods/:month/revalue { rate } → revaluation entry for approval */
  postRevaluation: async (month: string, rate: number) => mapEntry(await http.post<EntryView>(`/periods/${month}/revalue`, { rate: String(rate) })),

  /** PUT /periods/:month/notes { notes }: allowed in any month status, a closed month included; blank clears it */
  savePeriodNotes: async (month: string, notes: string) => mapPeriod(await http.put<PeriodView>(`/periods/${month}/notes`, { notes: notes.trim() })),

  /** POST /periods/:month/close */
  runClose: async (month: string) => {
    await http.post(`/periods/${month}/close`);
  },

  /** POST /periods/:month/approve-close (the CEO; never the person who ran it) */
  approveClose: async (month: string) => {
    await http.post(`/periods/${month}/approve-close`);
  },

  /** POST /periods/:month/reject-close { reason } */
  rejectClose: async (month: string, reason: string) => {
    await http.post(`/periods/${month}/reject-close`, { reason });
  },

  /** POST /periods/:month/reopen { reason } (Owner or CEO, after "confirm again"; logged and alerted) */
  reopen: async (month: string, reason: string) => {
    await http.post(`/periods/${month}/reopen`, { reason });
  },

  /** GET /exchange-rates → the latest saved rate of each month */
  rates: async () => {
    const rows = await http.get<ExchangeRateView[]>("/exchange-rates");
    const byMonth = new Map<string, ExchangeRate>();
    for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date))) byMonth.set(r.date.slice(0, 7), { month: r.date.slice(0, 7), rate: r.rate });
    return [...byMonth.values()];
  },

  /** GET /finance-projects (name is "CODE · Name" for the dropdowns; code, projectName, notes and active are for the Projects tab) */
  projects: async (): Promise<FinanceProject[]> => (await http.get<FinanceProjectView[]>("/finance-projects")).map(mapProject),

  /** There are no approval tiers any more (decision D26): the Director approves any amount. */
  approvalLimits: async (): Promise<ApprovalLimit[]> => [{ role: "director", label: "Director", upTo: null }],

  /** POST /bank-accounts/:id/reveal (the caller confirms again first; every reveal is logged) */
  revealBankNumber: async (accountId: string) => (await http.post<{ value: string }>(`/bank-accounts/${accountId}/reveal`)).value,

  /** POST /exchange-rates */
  createRate: (date: string, rate: string) => http.post<ExchangeRateView>("/exchange-rates", { date, rate }),
};
