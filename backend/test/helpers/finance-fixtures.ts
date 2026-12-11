import type request from 'supertest';
import { dec } from '../../src/common/money';
import { lastDayOfMonth } from '../../src/common/pakistan-time';
import { LedgerPostingPort } from '../../src/finance/ledger-posting.port';
import { PrismaService } from '../../src/prisma/prisma.service';
import type { TestApp } from './app';

/**
 * Shared builders for the books of Modules 10, 11 and 12 tests: the same entries, invoices and month closes in every module, made
 * through the real HTTP API as the real people (Finance prepares, the Director approves, decision D26). Nothing here reads or writes
 * the database directly, except the one payroll entry a month close needs (made through the same port Module 8 uses).
 *
 * Use months far from "today" (2026-08 to 2026-10) so a test does not depend on the day it runs. Call `t.signInAll()` first.
 * The account codes are those of the development chart (`prisma/seed-cycle3.ts`).
 */
export const API = '/api/v1';
export const OWNER = 'ACV-0001';
export const DIRECTOR = 'ACV-0003';
export const FINANCE = 'ACV-0010';

/** The accounts of the development chart that tests use most (codes as in `prisma/seed-cycle3.ts`). */
export const CODES = {
  bankPkr: '1100',
  bankUsd: '1110',
  receivable: '1200',
  payable: '2100',
  salaryPayable: '2200',
  loans: '2500',
  shareCapital: '3100',
  retainedEarnings: '3300',
  serviceIncome: '4100',
  fxGainLoss: '4900',
  salaryExpense: '5100',
  officeExpense: '5200',
  software: '5300',
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An error that says which step failed and what the server answered (so a failing test shows the reason, not just a status). */
function failure(step: string, r: request.Response): Error {
  return new Error(`${step} failed: ${r.status} ${JSON.stringify(r.body)}`);
}

// ------------------------------------------------------------------------------------------------------------------- accounts

const charts = new WeakMap<TestApp, Map<string, string>>();

/** The id of an account by its code (cached per test app; refreshed once when a code is not known yet). A UUID is returned as it is. */
export async function accountId(t: TestApp, codeOrId: string): Promise<string> {
  if (UUID.test(codeOrId)) return codeOrId;
  let chart = charts.get(t);
  if (!chart?.has(codeOrId)) {
    const r = await t.as(FINANCE).get(`${API}/accounts`);
    if (r.status !== 200) throw failure('Listing the chart of accounts', r);
    chart = new Map((r.body as Array<{ code: string; id: string }>).map((a) => [a.code, a.id]));
    charts.set(t, chart);
  }
  const id = chart.get(codeOrId);
  if (!id) throw new Error(`No account has the code ${codeOrId} in the chart of accounts`);
  return id;
}

// ------------------------------------------------------------------------------------------------------------------- entries

/** One line of an entry. `account` is an account code ('5200') or an account id. Amounts are strings like '1500.00'. */
export interface FixtureLine {
  account: string;
  debit?: string;
  credit?: string;
  description?: string;
  partyId?: string;
  /** An Emp-ID to tag the line with (salary lines). */
  empId?: string;
}

export interface PostEntryInput {
  /** The entry date, YYYY-MM-DD. */
  date: string;
  lines: FixtureLine[];
  /** Who prepares it. Default ACV-0010 (Finance). */
  maker?: string;
  /** Who approves it. Default ACV-0003 (the Director). Use ACV-0001 (the Owner) only for an entry the Director made. */
  approver?: string;
  /** The entry description. */
  memo?: string;
  currency?: 'PKR' | 'USD';
  /** USD only: PKR per 1 USD. */
  exchangeRate?: string;
  projectId?: string;
}

/** Approves an entry as `approver`, confirming again first when the amount asks for it. Throws with the server's answer on any other refusal. */
export async function approveEntry(t: TestApp, entryId: string, approver: string = DIRECTOR): Promise<void> {
  const approve = () => t.as(approver).post(`${API}/journal-entries/${entryId}/approve`).send({});
  let r = await approve();
  if (r.status === 403 && (r.body as { code?: string }).code === 'step_up_required') {
    await t.stepUp(approver);
    r = await approve();
  }
  if (r.status !== 200) throw failure(`Approving entry ${entryId} as ${approver}`, r);
}

/**
 * Creates an entry, submits it, confirms again when the amount needs it, and approves it, so it is POSTED. Returns the entry number
 * (JE-2026-0001). Defaults: made by Finance (ACV-0010), approved by the Director (ACV-0003).
 */
export async function postEntry(t: TestApp, input: PostEntryInput): Promise<string> {
  const maker = input.maker ?? FINANCE;
  const lines = await Promise.all(
    input.lines.map(async (l) => ({
      accountId: await accountId(t, l.account),
      ...(l.debit !== undefined ? { debit: l.debit } : {}),
      ...(l.credit !== undefined ? { credit: l.credit } : {}),
      ...(l.description !== undefined ? { description: l.description } : {}),
      ...(l.partyId !== undefined ? { partyId: l.partyId } : {}),
      ...(l.empId !== undefined ? { empId: l.empId } : {}),
    })),
  );
  const created = await t.as(maker).post(`${API}/journal-entries`).send({
    date: input.date,
    description: input.memo ?? 'Fixture entry',
    lines,
    submit: true,
    ...(input.currency ? { currency: input.currency } : {}),
    ...(input.exchangeRate ? { exchangeRate: input.exchangeRate } : {}),
    ...(input.projectId ? { projectId: input.projectId } : {}),
  });
  if (created.status !== 201) throw failure(`Creating an entry as ${maker}`, created);
  const entry = created.body as { id: string; number: string };
  await approveEntry(t, entry.id, input.approver ?? DIRECTOR);
  return entry.number;
}

/** A two-line entry: debit one account, credit another, same amount. A shortcut over `postEntry`. */
export function pair(amount: string, debit: string = CODES.officeExpense, credit: string = CODES.bankPkr): FixtureLine[] {
  return [
    { account: debit, debit: amount },
    { account: credit, credit: amount },
  ];
}

// ------------------------------------------------------------------------------------------------------------------- invoices

let clientCounter = 0;

export interface MakeInvoiceInput {
  issueDate: string;
  /** Default: the issue date. */
  dueDate?: string;
  /** The invoice total in PKR (one line, quantity 1). */
  amount: string;
  /** An existing client (party id). Default: a new client is created. */
  partyId?: string;
  partyName?: string;
  /** The income account code of the line. Default 4100 (service income). */
  accountCode?: string;
  description?: string;
  projectId?: string;
  maker?: string;
  approver?: string;
  /** Also record a payment received for it, and approve that too. */
  pay?: { date: string; amount?: string; bankCode?: string };
}

export interface MadeInvoice {
  id: string;
  number: string;
  partyId: string;
  /** The journal entry of the invoice (posted). */
  entryId: string;
  entryNumber: string;
  /** Set when `pay` was given: the payment and its (posted) journal entry. */
  paymentId?: string;
  paymentEntryId?: string;
  paymentEntryNumber?: string;
}

/** A new client (party). Returns its id. */
export async function makeClient(t: TestApp, name?: string, maker: string = FINANCE): Promise<string> {
  const r = await t.as(maker).post(`${API}/parties`).send({ kind: 'client', name: name ?? `Fixture client ${++clientCounter}`, currency: 'PKR' });
  if (r.status !== 201) throw failure('Creating a client', r);
  return (r.body as { id: string }).id;
}

/**
 * Creates a client invoice (Dr receivable / Cr income), approves its entry, and optionally records and approves a payment received
 * for it (Dr bank / Cr receivable) dated `pay.date`. Both entries are posted when this returns.
 */
export async function makeInvoice(t: TestApp, input: MakeInvoiceInput): Promise<MadeInvoice> {
  const maker = input.maker ?? FINANCE;
  const approver = input.approver ?? DIRECTOR;
  const partyId = input.partyId ?? (await makeClient(t, input.partyName, maker));
  const created = await t.as(maker).post(`${API}/invoices`).send({
    partyId,
    issueDate: input.issueDate,
    dueDate: input.dueDate ?? input.issueDate,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    lines: [{ description: input.description ?? 'Services', quantity: '1', unitPrice: input.amount, accountCode: input.accountCode ?? CODES.serviceIncome }],
  });
  if (created.status !== 201) throw failure('Creating an invoice', created);
  const invoice = created.body as { id: string; number: string; entryId: string; entryNumber: string };
  await approveEntry(t, invoice.entryId, approver);
  const made: MadeInvoice = { id: invoice.id, number: invoice.number, partyId, entryId: invoice.entryId, entryNumber: invoice.entryNumber };
  if (input.pay) {
    const amount = input.pay.amount ?? input.amount;
    const payment = await t.as(maker).post(`${API}/payments`).send({
      direction: 'received',
      partyId,
      bankAccountId: await accountId(t, input.pay.bankCode ?? CODES.bankPkr),
      paymentDate: input.pay.date,
      amount,
      allocations: [{ invoiceId: invoice.id, amount }],
    });
    if (payment.status !== 201) throw failure('Recording a payment', payment);
    const paid = payment.body as { id: string; entryId: string; entryNumber: string };
    await approveEntry(t, paid.entryId, approver);
    made.paymentId = paid.id;
    made.paymentEntryId = paid.entryId;
    made.paymentEntryNumber = paid.entryNumber;
  }
  return made;
}

// ------------------------------------------------------------------------------------------------------------------- month close

/**
 * Posts the salary entry the month-close checklist asks for ("payroll posted"), the way Module 8 does (through the ledger port,
 * made by Finance), and approves it. Dated the last day of `month`. Returns the entry number.
 */
export async function postPayrollEntry(t: TestApp, month: string, amount = '1000.00', approver: string = DIRECTOR): Promise<string> {
  const prisma = t.app.get(PrismaService);
  const finance = await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE }, select: { id: true } });
  const entry = await prisma.$transaction((tx) =>
    t.app.get(LedgerPostingPort).createSystemEntry(tx, {
      source: 'payroll',
      sourceRef: `fixture-${month}`,
      purpose: 'salary',
      entryDate: lastDayOfMonth(month),
      description: `Salaries ${month}`,
      makerId: finance.id,
      lines: [
        { accountRole: 'salary_expense', debit: dec(amount) },
        { accountRole: 'salary_payable', credit: dec(amount) },
      ],
    }),
  );
  await approveEntry(t, entry.id, approver);
  return entry.number;
}

export interface CloseMonthInput {
  /** Runs the close. Default ACV-0010 (Finance). */
  requester?: string;
  /** Approves the close. Default ACV-0003 (the Director). */
  approver?: string;
  /** The salary entry made when the month has none yet. */
  payrollAmount?: string;
}

/**
 * Closes a month the way the people do: Finance runs the close (after the "payroll posted" item is met), the Director approves it.
 * Every other checklist item must already be done (post or reject the pending entries first; a USD balance needs its revaluation);
 * if one is not, this throws and names it. Emits `finance.period.close_requested` and then `finance.period.closed`.
 */
export async function closeMonth(t: TestApp, month: string, input: CloseMonthInput = {}): Promise<void> {
  const requester = input.requester ?? FINANCE;
  const approver = input.approver ?? DIRECTOR;
  const period = async () => {
    const r = await t.as(requester).get(`${API}/periods/${month}`);
    if (r.status !== 200) throw failure(`Reading the period ${month}`, r);
    return r.body as { checklist: Array<{ key: string; done: boolean }> };
  };
  if (!(await period()).checklist.find((c) => c.key === 'payroll_posted')?.done) await postPayrollEntry(t, month, input.payrollAmount, approver);
  const open = (await period()).checklist.filter((c) => !c.done).map((c) => c.key);
  if (open.length) throw new Error(`The close checklist of ${month} is not complete: ${open.join(', ')}`);
  const asked = await t.as(requester).post(`${API}/periods/${month}/close`);
  if (asked.status !== 200) throw failure(`Closing ${month} as ${requester}`, asked);
  const approved = await t.as(approver).post(`${API}/periods/${month}/approve-close`);
  if (approved.status !== 200) throw failure(`Approving the close of ${month} as ${approver}`, approved);
}
