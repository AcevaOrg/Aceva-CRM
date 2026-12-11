/**
 * Mock-mode tables and synchronous operations for Module 9.
 * api.ts wraps these in mock(); approvals.ts calls them directly.
 * Deleted when the module is connected to the NestJS API (spec §13).
 */
import { ApiError, notFound } from "@/lib/api/mock";
import { permissionsFor, type Permission } from "@/lib/auth/permissions";
import { employeesTable } from "@/lib/directory";
import { uid } from "@/lib/utils";
import { table } from "@/mocks/db";
import { FIN_PROJECTS, generateLedger, seedAccounts, seedParties, type LedgerSeed } from "@/mocks/seed/ledger";
import type { Currency } from "@/types";
import {
  approverFor, balanceCheck, ceoNotified, CEO_NOTIFY_ABOVE, DIRECTOR_MADE_IT, entryBaseTotal, flatten, inBooks, lineTotals, m2, monthKeyOf,
  netByAccount, num, round2, touchesCapitalOrLoan, type ApproverRoute,
} from "./logic";
import { suggestProjectCode } from "./quick-add-logic";
import type {
  Account, AccountGroup, BankStatementLine, Bill, ChecklistItem, FinancePeriod, FinanceProject, JournalEntry, JournalLine, LedgerCashLine,
  NewEntryInput, Party, ReceivableDoc, RevaluationPreview,
} from "./types";

const seed = () => table<LedgerSeed>("ledger.seed", () => [generateLedger()])[0];

export const accountsTable = () => table<Account>("ledger.accounts", seedAccounts);
export const entriesTable = () => table<JournalEntry>("ledger.entries", () => seed().entries);
export const receivablesTable = () => table<ReceivableDoc>("ledger.receivables", () => seed().receivables);
export const billsTable = () => table<Bill>("ledger.bills", () => seed().bills);
export const statementTable = () => table<BankStatementLine>("ledger.statement", () => seed().statement);
export const periodsTable = () => table<FinancePeriod>("ledger.periods", () => seed().periods);
export const ratesTable = () => table("ledger.rates", () => seed().rates);
export const partiesTable = () => table<Party>("ledger.parties", seedParties);
export const projectsList = () => FIN_PROJECTS;

const nowIso = () => new Date().toISOString();

/* ---------------- Balances ---------------- */

export function bookLines() {
  return flatten(entriesTable().filter(inBooks));
}

/** Accounts with balances (natural sign, PKR) and USD balances; header accounts roll up children. */
export function accountsWithBalances(asOf?: number): Account[] {
  const net = netByAccount(bookLines(), { to: asOf });
  const accounts = accountsTable();
  const sign = (a: Account) => (a.group === "asset" || a.group === "expense" ? 1 : -1);
  const own = new Map(accounts.map((a) => [a.id, net.get(a.id) ?? { base: 0, usd: 0 }]));
  const rollup = (id: string): number => {
    const kids = accounts.filter((a) => a.parentId === id);
    return (own.get(id)?.base ?? 0) + kids.reduce((s, k) => s + rollup(k.id), 0);
  };
  return accounts.map((a) => {
    const base = a.isHeader ? rollup(a.id) : (own.get(a.id)?.base ?? 0);
    return {
      ...a,
      balance: { amount: m2(base * sign(a)), currency: "PKR" as Currency },
      foreignBalance: a.currency === "USD" ? { amount: m2((own.get(a.id)?.usd ?? 0) * sign(a)), currency: "USD" as Currency } : undefined,
    };
  });
}

export function currentRate(): number {
  const rates = ratesTable();
  return num(rates[rates.length - 1]?.rate ?? "283");
}

/* ---------------- Periods ---------------- */

export function periodOf(dateIso: string) {
  return periodsTable().find((p) => p.month === monthKeyOf(dateIso));
}

export function isLocked(dateIso: string) {
  const p = periodOf(dateIso);
  return p?.status === "closed" || p?.status === "closing";
}

export function checklistFor(month: string): ChecklistItem[] {
  const inMonth = entriesTable().filter((e) => monthKeyOf(e.date) === month);
  const waiting = inMonth.filter((e) => e.status === "draft" || e.status === "pending_approval").length;
  const stmt = statementTable().filter((s) => monthKeyOf(s.date) === month);
  const unmatched = stmt.filter((s) => !s.matchedLineKey).length;
  const payroll = inMonth.some((e) => inBooks(e) && e.source === "payroll" && e.lines.some((l) => l.accountId === "acc-5100"));
  const reval = inMonth.some((e) => inBooks(e) && e.source === "revaluation");
  // Trial balance: debit balances must equal credit balances across all accounts.
  const nets = [...netByAccount(bookLines()).values()].map((v) => v.base);
  const tb = lineTotals([{ debit: String(nets.filter((n) => n > 0).reduce((s, n) => s + n, 0)), credit: String(-nets.filter((n) => n < 0).reduce((s, n) => s + n, 0)) }]);
  const period = periodsTable().find((p) => p.month === month);
  // A month reconciled at an earlier close (and with no new statement lines) stays reconciled.
  const historic = !!period?.closedAt && stmt.length === 0;
  return [
    { key: "entries_posted", label: "All entries posted", done: waiting === 0, detail: waiting ? `${waiting} entr${waiting === 1 ? "y is" : "ies are"} still draft or waiting for approval` : "Nothing waiting" },
    {
      key: "bank_reconciled",
      label: "Bank reconciled",
      done: !!historic || (stmt.length > 0 && unmatched === 0),
      detail: historic ? "Reconciled" : stmt.length === 0 ? "No bank statement imported yet" : unmatched ? `${unmatched} statement line${unmatched === 1 ? "" : "s"} not matched` : "Every line matched",
    },
    { key: "payroll_posted", label: "Payroll posted", done: payroll, detail: payroll ? "Salary expense is in the ledger" : "Run payroll for the month first (Payroll module)" },
    { key: "usd_revalued", label: "USD balances revalued", done: reval, detail: reval ? "Revaluation posted" : "Post the month-end revaluation" },
    { key: "trial_balance", label: "Trial balance balanced", done: Math.abs(tb.diff) < 0.01, detail: `Debits ${tb.debit.toLocaleString("en-PK")} = credits ${tb.credit.toLocaleString("en-PK")}` },
  ];
}

/* ---------------- Entries ---------------- */

export function findEntry(idOrNumber: string) {
  const e = entriesTable().find((x) => x.id === idOrNumber || x.number === idOrNumber);
  if (!e) notFound("Journal entry");
  return e;
}

function nextEntryNumber() {
  const max = entriesTable().reduce((m, e) => Math.max(m, Number(e.number.split("-").pop()) || 0), 0);
  return `JE-${new Date().getFullYear()}-${String(max + 1).padStart(4, "0")}`;
}

function route(entry: JournalEntry) {
  const accounts = accountsTable();
  const base = entryBaseTotal(entry);
  const appr = approverFor(entry.createdBy, employeesTable());
  entry.baseTotal = { amount: m2(base), currency: "PKR" };
  entry.total = { amount: m2(lineTotals(entry.lines).debit), currency: entry.currency };
  entry.approverEmpId = appr.empId;
  entry.blocked = appr.blocked || undefined;
  entry.ceoNotified = ceoNotified(base, touchesCapitalOrLoan(entry.lines, accounts)) || undefined;
  entry.chain = [
    { label: "Prepared by (Finance)", empId: entry.createdBy, state: entry.status === "draft" ? "waiting" : "done", at: entry.status === "draft" ? undefined : entry.createdAt },
    {
      label: "Approved by (Director)",
      empId: appr.empId,
      state: appr.blocked && entry.status === "pending_approval" ? "rejected" : entry.status === "pending_approval" ? "waiting" : inBooks(entry) ? "done" : "pending",
      at: entry.postedAt,
      note: appr.blocked ? "Blocked: the Director made it" : undefined,
    },
  ];
  return appr;
}

/** History notes when an entry is submitted: CEO notification (view only) or the maker-checker block. */
function routingNotes(entry: JournalEntry, appr: ApproverRoute, by: string, at: string) {
  if (entry.ceoNotified)
    entry.history.push({
      at,
      by,
      action: "ceo_notified",
      note: `Above PKR ${CEO_NOTIFY_ABOVE.toLocaleString("en-PK")}, or a capital or loan entry: the CEO / Founder / Owner is notified (view only). The Director approves.`,
    });
  if (appr.blocked) entry.history.push({ at, by, action: "blocked", note: DIRECTOR_MADE_IT });
}

/** Does this person hold the permission now (role and duties)? The server is the real lock. */
function may(empId: string, p: Permission) {
  const e = employeesTable().find((x) => x.empId === empId && x.status !== "left");
  return !!e && permissionsFor(e.role, e.duties).has(p);
}

export function validateEntry(input: Pick<NewEntryInput, "date" | "lines">) {
  const check = balanceCheck(input.lines);
  if (!check.ok) throw new ApiError("validation", check.problems[0] ?? "The entry is not balanced.");
  const accounts = accountsTable();
  for (const l of input.lines) {
    const a = accounts.find((x) => x.id === l.accountId);
    if (!a || a.isHeader || !a.active) throw new ApiError("validation", `Account ${a?.code ?? l.accountId} can't take postings.`);
  }
  if (isLocked(input.date)) {
    const p = periodOf(input.date)!;
    throw new ApiError("period_closed", `${p.month} is closed. Only the Director can reopen it.`);
  }
}

/** Maker-checker: an entry the Director made has no one to approve it, so it can't be submitted. */
function assertCanSubmit(by: string) {
  if (approverFor(by, employeesTable()).blocked) throw new ApiError("forbidden", DIRECTOR_MADE_IT, 403);
}

export function saveEntry(input: NewEntryInput, by: string): JournalEntry {
  const lines = input.lines.filter((l) => num(l.debit) > 0 || num(l.credit) > 0 || l.baseDebit || l.baseCredit);
  if (input.submit) {
    assertCanSubmit(by);
    validateEntry({ ...input, lines });
  }
  else if (isLocked(input.date)) throw new ApiError("period_closed", "That month is closed. Only the Director can reopen it.");
  const now = nowIso();
  let entry = input.draftId ? entriesTable().find((e) => e.id === input.draftId) : undefined;
  if (entry && entry.status !== "draft") throw new ApiError("validation", "Only drafts can be edited. Posted entries are corrected with a reversing entry.");
  if (!entry) {
    entry = {
      id: uid("je"),
      number: nextEntryNumber(),
      date: input.date,
      description: input.description,
      notes: input.notes?.trim() || undefined,
      source: input.source ?? "manual",
      projectId: input.projectId || undefined,
      currency: input.currency,
      exchangeRate: input.currency === "PKR" ? "1" : input.exchangeRate,
      lines: [],
      total: { amount: "0.00", currency: input.currency },
      baseTotal: { amount: "0.00", currency: "PKR" },
      status: "draft",
      createdBy: by,
      createdAt: now,
      chain: [],
      attachments: input.attachments ?? [],
      history: [{ at: now, by, action: "created" }],
    };
    entriesTable().unshift(entry);
  } else {
    Object.assign(entry, {
      date: input.date,
      description: input.description,
      notes: input.notes?.trim() || undefined,
      projectId: input.projectId || undefined,
      currency: input.currency,
      exchangeRate: input.currency === "PKR" ? "1" : input.exchangeRate,
      attachments: input.attachments ?? entry.attachments,
    });
    entry.history.push({ at: now, by, action: "edited" });
  }
  entry.lines = lines.map((l) => ({ ...l, id: uid("ln") }));
  entry.rejectionNote = undefined;
  if (input.submit) {
    entry.status = "pending_approval";
    entry.history.push({ at: now, by, action: "submitted" });
  }
  const appr = route(entry);
  if (input.submit) routingNotes(entry, appr, by, now);
  return entry;
}

export function submitEntry(id: string, by: string) {
  const e = findEntry(id);
  if (e.status !== "draft") throw new ApiError("validation", "Only drafts can be submitted.");
  assertCanSubmit(e.createdBy);
  validateEntry(e);
  const now = nowIso();
  e.status = "pending_approval";
  e.rejectionNote = undefined;
  e.history.push({ at: now, by, action: "submitted" });
  routingNotes(e, route(e), by, now);
}

export function approveEntry(id: string, by: string) {
  const e = findEntry(id);
  if (e.status !== "pending_approval") throw new ApiError("validation", "This entry isn't waiting for approval.");
  if (e.createdBy === by) throw new ApiError("forbidden", e.blocked ? DIRECTOR_MADE_IT : "You prepared this entry, so you can't approve it.", 403);
  if (e.blocked) throw new ApiError("forbidden", DIRECTOR_MADE_IT, 403);
  if (e.approverEmpId !== by || !may(by, "finance.entry_approve")) throw new ApiError("forbidden", "Only the Director approves journal entries.", 403);
  if (isLocked(e.date)) throw new ApiError("period_closed", "The entry's month is closed.");
  const now = nowIso();
  e.status = "posted";
  e.postedAt = now;
  e.history.push({ at: now, by, action: "approved" }, { at: now, by, action: "posted" });
  route(e);
  e.chain[1] = { ...e.chain[1], empId: by, state: "done", at: now };
  if (e.reversalOf) {
    const orig = entriesTable().find((x) => x.id === e.reversalOf);
    if (orig) {
      orig.status = "reversed";
      orig.reversedBy = e.id;
      orig.history.push({ at: now, by, action: "reversed", note: `Reversed by ${e.number}` });
    }
  }
  // Bank statement lines created from "missing in ledger" get matched automatically.
  statementTable().forEach((s) => {
    if (s.suggestion === `entry:${e.id}`) {
      const line = e.lines.find((l) => l.accountId === s.bankAccountId);
      if (line) s.matchedLineKey = `${e.id}:${line.id}`;
    }
  });
}

export function rejectEntry(id: string, by: string, reason: string) {
  const e = findEntry(id);
  if (e.status !== "pending_approval") throw new ApiError("validation", "This entry isn't waiting for approval.");
  if (e.approverEmpId !== by || !may(by, "finance.entry_approve")) throw new ApiError("forbidden", "Only the Director can send an entry back.", 403);
  e.status = "draft";
  e.rejectionNote = reason;
  e.history.push({ at: nowIso(), by, action: "rejected", note: reason });
  route(e);
}

/** A mistake is fixed with a reversing entry (plan §13). Creates a linked reversing DRAFT. */
export function reverseEntry(id: string, by: string, reason: string): JournalEntry {
  const e = findEntry(id);
  if (e.status !== "posted") throw new ApiError("validation", "Only posted entries can be reversed.");
  if (entriesTable().some((x) => x.reversalOf === e.id && x.status !== "reversed")) throw new ApiError("validation", "A reversal for this entry already exists.");
  const lines: Omit<JournalLine, "id">[] = e.lines.map((l) => ({
    accountId: l.accountId,
    description: l.description,
    debit: l.credit,
    credit: l.debit,
    baseDebit: l.baseCredit,
    baseCredit: l.baseDebit,
    partyId: l.partyId,
    empId: l.empId,
  }));
  const today = nowIso();
  // The reversal is dated today: the original month may already be closed.
  const r = saveEntry(
    { date: today, description: `Reversal of ${e.number}: ${reason}`, currency: e.currency, exchangeRate: e.exchangeRate, lines, projectId: e.projectId, source: "reversal", submit: false },
    by,
  );
  r.reversalOf = e.id;
  r.history.push({ at: today, by, action: "created", note: `Reverses ${e.number}` });
  return r;
}

/**
 * Spreadsheet edit of a posted row (M11): never changes the posted entry. Creates a reversing
 * draft and a corrected draft for normal approval (plan §15).
 */
export function correctionFor(entryId: string, lineId: string, field: "description" | "debit" | "credit", value: string, by: string, reason?: string) {
  const e = findEntry(entryId);
  const reversal = reverseEntry(e.id, by, reason?.trim() || `correcting ${field} on line`);
  const lines = e.lines.map((l) => {
    const copy: Omit<JournalLine, "id"> = { ...l };
    if (l.id === lineId) {
      if (field === "description") copy.description = value;
      else copy[field] = m2(num(value));
    }
    return copy;
  });
  // Rebalance a simple two-line entry so the corrected draft can be submitted after review.
  if (field !== "description" && lines.length === 2) {
    const other = lines.find((_, i) => e.lines[i].id !== lineId)!;
    const changed = lines.find((_, i) => e.lines[i].id === lineId)!;
    if (num(changed.debit) > 0) other.credit = changed.debit;
    else other.debit = changed.credit;
    delete other.baseDebit;
    delete other.baseCredit;
    delete changed.baseDebit;
    delete changed.baseCredit;
  }
  const corrected = saveEntry({ date: nowIso(), description: `Corrected copy of ${e.number}`, currency: e.currency, exchangeRate: e.exchangeRate, lines, projectId: e.projectId, submit: false }, by);
  return { reversal, corrected };
}

/* ---------------- Bank reconciliation ---------------- */

export function cashLines(bankAccountId: string, month: string): LedgerCashLine[] {
  const matched = new Set(statementTable().map((s) => s.matchedLineKey).filter(Boolean));
  return bookLines()
    .filter((l) => l.accountId === bankAccountId && monthKeyOf(l.date) === month)
    .map((l) => ({ key: l.key, entryId: l.entryId, entryNumber: l.entryNumber, date: l.date, description: l.description, amount: m2(l.dr - l.cr), matched: matched.has(l.key) }));
}

export function suggestMatches(bankAccountId: string, month: string) {
  const lines = cashLines(bankAccountId, month).filter((l) => !l.matched);
  const used = new Set<string>();
  for (const s of statementTable().filter((x) => x.bankAccountId === bankAccountId && monthKeyOf(x.date) === month && !x.matchedLineKey)) {
    const cand = lines.find(
      (l) => !used.has(l.key) && Math.abs(num(l.amount) - num(s.amount)) < 0.01 && Math.abs(new Date(l.date).getTime() - new Date(s.date).getTime()) <= 4 * 86_400_000,
    );
    if (cand) {
      used.add(cand.key);
      s.suggestion = cand.key;
    } else if (!s.suggestion?.startsWith("entry:")) s.suggestion = undefined;
  }
}

/* ---------------- Revaluation and close ---------------- */

export function revaluationPreview(month: string, rate: number): RevaluationPreview {
  const net = netByAccount(bookLines());
  const rows = accountsTable()
    .filter((a) => a.currency === "USD" && !a.isHeader)
    .map((a) => {
      const n = net.get(a.id) ?? { base: 0, usd: 0 };
      const revalued = round2(n.usd * rate);
      return { accountId: a.id, foreign: m2(n.usd), bookBase: m2(n.base), revaluedBase: m2(revalued), difference: m2(revalued - n.base) };
    });
  return { month, rate: rate.toFixed(2), rows, total: m2(rows.reduce((s, r) => s + num(r.difference), 0)) };
}

/** Run by the finance person; approved by the Director (maker-checker). */
export function closeMonth(month: string, by: string) {
  const p = periodsTable().find((x) => x.month === month);
  if (!p) notFound("Period");
  if (!may(by, "finance.close") || !may(by, "finance.entry_create")) throw new ApiError("forbidden", "The finance person runs the close and the Director approves it.", 403);
  const list = checklistFor(month);
  const missing = list.filter((c) => !c.done);
  if (missing.length) throw new ApiError("validation", `Finish the checklist first: ${missing.map((m) => m.label.toLowerCase()).join(", ")}.`);
  p.status = "closing";
  p.closedBy = by;
  p.closedAt = nowIso();
  p.approvedBy = undefined;
  p.approvedAt = undefined;
}

export function approveClose(month: string, by: string) {
  const p = periodsTable().find((x) => x.month === month);
  if (!p || p.status !== "closing") throw new ApiError("validation", "This month isn't waiting for close approval.");
  if (p.closedBy === by) throw new ApiError("forbidden", "You ran the close, so you can't approve it.", 403);
  if (!may(by, "finance.close_approve")) throw new ApiError("forbidden", "Only the Director approves a month close.", 403);
  p.status = "closed";
  p.approvedBy = by;
  p.approvedAt = nowIso();
}

export function rejectClose(month: string, by: string, reason: string) {
  const p = periodsTable().find((x) => x.month === month);
  if (!p) notFound("Period");
  if (!may(by, "finance.close_approve")) throw new ApiError("forbidden", "Only the Director can send a close back.", 403);
  p.status = "open";
  p.reopenReason = `Close sent back by ${by}: ${reason}`;
}

/** Director only, with step-up and a written reason. Logged; the CEO / Founder / Owner is notified. */
export function reopenMonth(month: string, by: string, reason: string) {
  const p = periodsTable().find((x) => x.month === month);
  if (!p || p.status !== "closed") throw new ApiError("validation", "Only a closed month can be reopened.");
  if (!may(by, "finance.reopen")) throw new ApiError("forbidden", "Only the Director or the Owner can reopen a closed month.", 403);
  p.status = "reopened";
  p.reopenReason = `${reason} (reopened by ${by}; the CEO / Founder / Owner was notified)`;
}

/* ---------------- Notes and new records (demo) ---------------- */

/** The most characters a finance note may hold (the server's rule too). */
export const NOTE_MAX = 2000;

/** A finance note the way the real server keeps it: trimmed, blank = none, at most 2000 characters. */
export function cleanNote(notes: string | undefined): string | undefined {
  const text = notes?.trim() ?? "";
  if (text.length > NOTE_MAX) throw new ApiError("validation", `A note can be at most ${NOTE_MAX} characters.`);
  return text || undefined;
}

/** Saves the note on a record found in a table (blank clears it). */
function writeNote<T extends { notes?: string }>(record: T | undefined, notes: string, what: string): T {
  if (!record) notFound(what);
  record.notes = cleanNote(notes);
  return record;
}

export const setBillNotes = (billId: string, notes: string) => writeNote(billsTable().find((b) => b.id === billId), notes, "Bill");
export const setAccountNotes = (accountId: string, notes: string) => writeNote(accountsTable().find((a) => a.id === accountId), notes, "Account");
export const setPartyNotes = (partyId: string, notes: string) => writeNote(partiesTable().find((p) => p.id === partyId), notes, "Party");
export const setProjectNotes = (projectId: string, notes: string) => writeNote(projectsList().find((p) => p.id === projectId), notes, "Project");

/** A month's note: allowed in any status, a closed month included (a note is not a posting). */
export function setPeriodNotes(month: string, notes: string): FinancePeriod {
  const p = writeNote(periodsTable().find((x) => x.month === month), notes, "Period");
  return { ...p, checklist: checklistFor(month) };
}

export function addAccount(input: { code: string; name: string; group: AccountGroup; parentId?: string; currency: Currency; notes?: string }): Account {
  if (accountsTable().some((a) => a.code === input.code)) throw new ApiError("validation", `Code ${input.code} is already used.`);
  const notes = cleanNote(input.notes);
  const a: Account = {
    id: `acc-${input.code}`,
    ...input,
    notes,
    kind: input.group === "income" ? "revenue" : input.group === "expense" ? "expense" : undefined,
    active: true,
    balance: { amount: "0.00", currency: "PKR" },
  };
  accountsTable().push(a);
  return a;
}

export function addBankAccount(input: { code: string; name: string; currency: Currency; bankName: string; accountNumber: string; notes?: string }): Account {
  if (accountsTable().some((a) => a.code === input.code)) throw new ApiError("validation", `Code ${input.code} is already used.`);
  const notes = cleanNote(input.notes);
  const a: Account = {
    id: `acc-${input.code}`,
    code: input.code,
    name: input.name,
    group: "asset",
    kind: "cash",
    parentId: accountsTable().find((x) => x.isBank)?.parentId,
    currency: input.currency,
    isBank: true,
    bankName: input.bankName,
    bankAccountNumber: input.accountNumber,
    notes,
    active: true,
    balance: { amount: "0.00", currency: "PKR" },
  };
  accountsTable().push(a);
  return a;
}

export function addParty(input: Omit<Party, "id" | "balance">): Party {
  const notes = cleanNote(input.notes);
  const p: Party = { ...input, notes, id: uid(input.kind === "client" ? "cl" : "vn"), balance: { amount: "0.00", currency: "PKR" } };
  partiesTable().push(p);
  return p;
}

/** The projects with the details the Projects tab shows. The seeded projects have no code of their own: one is made from the name. */
export function projectsWithDetails(): FinanceProject[] {
  return projectsList().map((p) => ({ ...p, code: p.code ?? suggestProjectCode(p.name), projectName: p.projectName ?? p.name, active: p.active ?? true }));
}

export function addProject(input: { code: string; name: string; notes?: string }): FinanceProject {
  const notes = cleanNote(input.notes);
  const p: FinanceProject = { id: uid("pr"), name: `${input.code} · ${input.name}`, code: input.code, projectName: input.name, active: true, notes };
  projectsList().push(p);
  return p;
}

export function partyBalances(): Party[] {
  const lines = bookLines();
  return partiesTable().map((p) => {
    const rel = lines.filter((l) => l.partyId === p.id && (l.accountId === "acc-1210" || l.accountId === "acc-1220" || l.accountId === "acc-2100"));
    const net = rel.reduce((s, l) => s + l.dr - l.cr, 0);
    return { ...p, balance: { amount: m2(p.kind === "client" ? net : -net), currency: "PKR" } };
  });
}
