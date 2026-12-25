import { z } from 'zod';
import { containsCardNumber } from './card';
import { empIdSchema } from './events';
import { currencySchema, daySchema, decisionReasonSchema, moneySchema, monthSchema, pageQuerySchema, positiveMoneySchema, rateSchema } from './shared';
import { financialStatementRoleSchema, type FinancialStatementRole } from './statements';

/**
 * Module 9 finance ledger: request schemas (validated by the server with createZodDto) and response types, shared with the website.
 * Owner: Track C. Other tracks read this file; they never edit it. A breaking change is coordinated through the schema owner.
 *
 * Money is always a decimal STRING ("1250.00"); responses carry exactly 2 decimals. PKR is the base currency; a USD entry keeps
 * the exchange rate (PKR per 1 USD) it was made with, and every line also carries its PKR ("base") amount.
 */

export const ledgerMonthQuerySchema = z.object({ month: monthSchema });
export const ledgerDayQuerySchema = z.object({ date: daySchema.optional() });

export const accountGroupSchema = z.enum(['asset', 'liability', 'equity', 'income', 'expense']);
export type AccountGroup = z.infer<typeof accountGroupSchema>;

export const journalSourceSchema = z.enum(['manual', 'invoice', 'bill', 'payment', 'transfer', 'payroll', 'payroll_payment', 'advance', 'reversal', 'revaluation', 'opening', 'daily_expense']);
export type JournalSource = z.infer<typeof journalSourceSchema>;

/** Stored statuses plus "reversed" (a posted entry whose reversing entry is posted; shown, never stored). */
export const entryStatusSchema = z.enum(['draft', 'pending_approval', 'posted', 'rejected', 'reversed']);
export type EntryStatus = z.infer<typeof entryStatusSchema>;

/** Amount on one side of a line: "0" / "0.00" / missing means "not this side". */
const sideSchema = moneySchema.optional();
const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).optional();

/** A free-text note on a finance record: up to 2000 characters, blank = none, and never a payment card number. */
// The message is what a person reads (the website shows it as "notes: ..."). About 1 in 10 long reference numbers also pass the card check, so it
// says what to do instead of only refusing.
export const CARD_NUMBER_IN_NOTE_MESSAGE = 'That looks like a payment card number, and card numbers must never be saved. If it is a reference or account number, write only its last 4 digits, for example: ref ending 1234.';
export const financeNoteSchema = z.string().trim().max(2000).refine((s) => !containsCardNumber(s), CARD_NUMBER_IN_NOTE_MESSAGE);
/** Body of the "save the note" routes of bills, payments, accounts, months and invoices: a blank note clears it. */
export const entityNotesSchema = z.object({ notes: financeNoteSchema }).strict();
export type EntityNotesInput = z.infer<typeof entityNotesSchema>;

// ----------------------------------------------------------------------------------------------------------- chart of accounts

/** Codes are numbers in the plan's five groups: 1xxx assets, 2xxx liabilities, 3xxx equity, 4xxx income, 5xxx expenses. */
export const GROUP_FIRST_DIGIT: Record<AccountGroup, string> = { asset: '1', liability: '2', equity: '3', income: '4', expense: '5' };

export const createAccountSchema = z
  .object({
    code: z.string().trim().regex(/^[1-5]\d{3,5}$/, 'An account code is 4 to 6 digits starting with 1 to 5'),
    name: text(120),
    group: accountGroupSchema,
    parentId: uuid.optional(),
    currency: currencySchema.default('PKR'),
    requiresOwnerApproval: z.boolean().optional(),
    isOci: z.boolean().optional(),
    notes: financeNoteSchema.optional(),
    /**
     * Module 10: what the account IS in the financial statements. Missing: income gets `revenue`, expense gets `expense`, a bank
     * account gets `cash`, anything else stays empty ("not mapped yet"). The server refuses a role that does not fit the group.
     */
    statementRole: financialStatementRoleSchema.nullable().optional(),
  })
  .refine((v) => v.code.startsWith(GROUP_FIRST_DIGIT[v.group]), { message: 'The code must start with the digit of its group (1 assets ... 5 expenses)', path: ['code'] });

export const updateAccountSchema = z.object({
  name: text(120).optional(),
  archived: z.boolean().optional(),
  requiresOwnerApproval: z.boolean().optional(),
  isOci: z.boolean().optional(),
  /** Module 10: change the statement role (null = not mapped yet). Refused once the account has posted lines in a closed month. */
  statementRole: financialStatementRoleSchema.nullable().optional(),
  reason: decisionReasonSchema,
});

export interface AccountView {
  id: string;
  code: string;
  name: string;
  group: AccountGroup;
  parentId: string | null;
  currency: 'PKR' | 'USD';
  isBank: boolean;
  /** Has active child accounts: groups others and takes no postings. */
  isHeader: boolean;
  requiresOwnerApproval: boolean;
  isOci: boolean;
  systemRole: string | null;
  /** A longer note; null when there is none. */
  notes: string | null;
  /** Module 10: what the account IS in the financial statements; null = not mapped yet (the statements warn about it). */
  statementRole: FinancialStatementRole | null;
  active: boolean;
  /** PKR balance of POSTED lines, natural sign (debit balance for assets and expenses, credit balance for the rest). */
  balance: string;
  /** USD accounts: USD balance of posted USD lines, natural sign. */
  foreignBalance: string | null;
}

// ----------------------------------------------------------------------------------------------------------- system account roles

/**
 * The roles that automatic postings (invoices, bills, payments, payroll, salary advances, USD revaluation) use to find an
 * account. One account per role and one role per account. A role account is an active PKR account of the right group that
 * is not a bank account and has no sub-accounts.
 */
export const systemAccountRoleSchema = z.enum([
  'accounts_receivable',
  'accounts_payable',
  'salary_expense',
  'salary_payable',
  'tax_payable',
  'payroll_deductions',
  'employee_advances',
  'fx_gain_loss',
]);
export type SystemAccountRoleKey = z.infer<typeof systemAccountRoleSchema>;

export interface SystemAccountRoleRule {
  label: string;
  /** The account groups that may hold the role. */
  groups: readonly AccountGroup[];
  /**
   * The account holds amounts that later automatic postings clear (what clients owe, salary still to be paid ...), so the
   * role moves only while the account it is on has never been used. Without it, posted history may stay where it is.
   */
  carriesBalance: boolean;
}

export const SYSTEM_ACCOUNT_ROLE_RULES: Record<SystemAccountRoleKey, SystemAccountRoleRule> = {
  accounts_receivable: { label: 'Accounts receivable (what clients owe)', groups: ['asset'], carriesBalance: true },
  accounts_payable: { label: 'Accounts payable (what is owed to vendors)', groups: ['liability'], carriesBalance: true },
  salary_expense: { label: 'Salary expense', groups: ['expense'], carriesBalance: false },
  salary_payable: { label: 'Salary payable', groups: ['liability'], carriesBalance: true },
  tax_payable: { label: 'Income tax payable (withheld from salaries)', groups: ['liability'], carriesBalance: true },
  payroll_deductions: { label: 'Other payroll deductions', groups: ['liability'], carriesBalance: true },
  employee_advances: { label: 'Employee advances', groups: ['asset'], carriesBalance: true },
  fx_gain_loss: { label: 'Exchange gain or loss', groups: ['income', 'expense'], carriesBalance: false },
};

/** PUT /settings/finance/account-roles/:role (the Director): give the role to an account, or move it there. */
export const assignSystemAccountRoleSchema = z.object({ accountId: uuid, reason: decisionReasonSchema });

/** GET /settings/finance/account-roles: every role, with the account that holds it (null = still to be assigned). */
export interface SystemAccountRoleView {
  role: SystemAccountRoleKey;
  label: string;
  groups: AccountGroup[];
  carriesBalance: boolean;
  account: { id: string; code: string; name: string } | null;
}

// ----------------------------------------------------------------------------------------------------------- bank accounts

export const createBankAccountSchema = z.object({
  code: z.string().trim().regex(/^1\d{3,5}$/, 'A bank account is an asset: its code starts with 1'),
  name: text(120),
  currency: currencySchema,
  bankName: text(120),
  accountNumber: z.string().trim().regex(/^[A-Za-z0-9 -]{4,40}$/, 'Enter the account number or IBAN'),
  notes: financeNoteSchema.optional(),
});

export const bankDetailsSchema = z.object({
  bankName: text(120),
  accountNumber: z.string().trim().regex(/^[A-Za-z0-9 -]{4,40}$/, 'Enter the account number or IBAN'),
  reason: decisionReasonSchema,
});

export interface BankAccountView {
  id: string;
  code: string;
  name: string;
  currency: 'PKR' | 'USD';
  bankName: string | null;
  /** Never the number: "•••• 1234" (or null when no details are stored). */
  accountNumberMasked: string | null;
  /** A longer note; null when there is none (it is the ledger account's note). */
  notes: string | null;
  active: boolean;
  /** PKR book balance of posted lines. */
  balance: string;
  /** USD accounts: the USD balance. */
  foreignBalance: string | null;
}

// ----------------------------------------------------------------------------------------------------------- parties, projects, rates

export const partyKindSchema = z.enum(['client', 'vendor']);
export const createPartySchema = z.object({
  kind: partyKindSchema,
  name: text(160),
  email: z.email().max(200).optional(),
  phone: optionalText(40),
  country: optionalText(80),
  address: optionalText(400),
  currency: currencySchema.default('PKR'),
  notes: financeNoteSchema.optional(),
});
// The currency of a create has a default (PKR); an update must NOT inherit it, or any edit (even only a note) would reset a USD client or vendor to PKR.
export const updatePartySchema = createPartySchema.omit({ kind: true }).extend({ currency: currencySchema.optional() }).partial().extend({ archived: z.boolean().optional() });
export const partyListQuerySchema = pageQuerySchema.extend({
  kind: partyKindSchema.optional(),
  q: z.string().trim().max(100).optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
});

export interface PartyView {
  id: string;
  kind: 'client' | 'vendor';
  name: string;
  email: string | null;
  phone: string | null;
  country: string | null;
  address: string | null;
  currency: 'PKR' | 'USD';
  /** A longer note, for example payment terms or contacts; null when there is none. */
  notes: string | null;
  active: boolean;
  /** Receivable (client) or payable (vendor) in PKR, from posted lines on the receivable / payable account. */
  balance: string;
}

export const createProjectSchema = z.object({ code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,20}$/, 'A short code, e.g. ACME-WEB'), name: text(160), notes: financeNoteSchema.optional() });
export const updateProjectSchema = z.object({ name: text(160).optional(), notes: financeNoteSchema.optional(), archived: z.boolean().optional() });
export interface FinanceProjectView {
  id: string;
  code: string;
  name: string;
  /** A longer note; null when there is none. */
  notes: string | null;
  active: boolean;
}

export const createRateSchema = z.object({ date: daySchema, currency: z.literal('USD').default('USD'), rate: rateSchema, source: optionalText(120) });
export const rateQuerySchema = z.object({ from: daySchema.optional(), to: daySchema.optional() });
export interface ExchangeRateView {
  id: string;
  date: string;
  currency: 'USD';
  /** PKR per 1 USD, 6 decimals. */
  rate: string;
  source: string | null;
}

// ----------------------------------------------------------------------------------------------------------- journal entries

/** The records a journal entry can be linked to, for traceability. Linking never posts anything. */
export const linkedRecordTypeSchema = z.enum(['daily_record', 'invoice', 'bill', 'subscription']);
export type LinkedRecordType = z.infer<typeof linkedRecordTypeSchema>;
export const recordLinkSchema = z.object({ type: linkedRecordTypeSchema, id: uuid }).strict();
export type RecordLinkInput = z.infer<typeof recordLinkSchema>;
/** POST /journal-entries/:id/links. `confirmDuplicate` links a record that is already in another entry. */
export const addEntryLinkSchema = z.object({ type: linkedRecordTypeSchema, id: uuid, confirmDuplicate: z.boolean().optional() }).strict();
export type AddEntryLinkInput = z.infer<typeof addEntryLinkSchema>;
export const linkableQuerySchema = z.object({ type: linkedRecordTypeSchema, q: z.string().trim().max(100).optional() });

export interface EntryLinkView {
  id: string;
  type: LinkedRecordType;
  recordId: string;
  /** DR-2026-0001, INV-..., BILL-..., SUB-... */
  reference: string;
  /** 'YYYY-MM' for a subscription, else empty. */
  period: string;
  title: string;
}

/** A journal entry a record is already in. */
export interface LedgerRefView {
  entryId: string;
  number: string;
  status: EntryStatus;
}

export interface LinkableRecordView {
  type: LinkedRecordType;
  id: string;
  reference: string;
  title: string;
  date: string;
  amount: string;
  postedIn: LedgerRefView[];
}

export const entryLineSchema = z
  .object({
    accountId: uuid,
    description: optionalText(300),
    debit: sideSchema,
    credit: sideSchema,
    partyId: uuid.optional(),
    empId: empIdSchema.optional(),
    /** The account type shown in the ledger for this line. Missing = the type of the account. */
    accountType: accountGroupSchema.optional(),
  })
  .refine((l) => (Number(l.debit ?? 0) > 0) !== (Number(l.credit ?? 0) > 0), { message: 'A line has a debit or a credit (one of them, more than zero)' });

export const createEntrySchema = z.object({
  date: daySchema,
  description: text(300),
  /** A longer note for the entry. Blank = none. Saved with the entry and changed only while it is a draft. */
  notes: financeNoteSchema.optional(),
  projectId: uuid.optional(),
  currency: currencySchema.default('PKR'),
  /** USD only: PKR per 1 USD. Missing = the saved rate for the entry date. */
  exchangeRate: rateSchema.optional(),
  lines: z.array(entryLineSchema).min(2, 'An entry needs at least two lines').max(200),
  /** Also finalize it in the same step (large entries go to the Director for approval). */
  submit: z.boolean().optional(),
  /** Records this entry was entered for. */
  links: z.array(recordLinkSchema).max(20).optional(),
  /** Link a record even though another entry already holds it. */
  confirmDuplicate: z.boolean().optional(),
});
export const updateEntrySchema = createEntrySchema.omit({ submit: true, links: true, confirmDuplicate: true });

export const reverseEntrySchema = z.object({ reason: decisionReasonSchema, date: daySchema.optional() });
export const approveEntrySchema = z.object({ note: optionalText(500) });

export const entryListQuerySchema = pageQuerySchema.extend({
  status: entryStatusSchema.or(z.literal('all')).optional(),
  month: monthSchema.optional(),
  source: journalSourceSchema.or(z.literal('all')).optional(),
  accountId: uuid.optional(),
  partyId: uuid.optional(),
  projectId: uuid.optional(),
  /** Only entries waiting for the caller's approval. */
  awaitingMe: z.enum(['true', 'false']).optional(),
  /** Entry dates, inclusive. */
  from: daySchema.optional(),
  to: daySchema.optional(),
  /** Entries with a line of this account type. */
  accountType: accountGroupSchema.optional(),
  q: z.string().trim().max(100).optional(),
});

export interface EntryLineView {
  id: string;
  lineNo: number;
  accountId: string;
  accountCode: string;
  accountName: string;
  description: string | null;
  debit: string;
  credit: string;
  baseDebit: string;
  baseCredit: string;
  partyId: string | null;
  partyName: string | null;
  empId: string | null;
  /** The type shown in the ledger: the one chosen for the line, else the account's. */
  accountType?: AccountGroup;
}

export interface EntryEventView {
  at: string;
  action: string;
  byEmpId: string | null;
  byName: string | null;
  note: string | null;
}

export interface EntryView {
  id: string;
  number: string;
  date: string;
  description: string;
  /** The maker's longer note; null when there is none (always null for entries the system creates). */
  notes: string | null;
  source: JournalSource;
  sourceRef: string | null;
  purpose: string | null;
  projectId: string | null;
  projectCode: string | null;
  currency: 'PKR' | 'USD';
  exchangeRate: string;
  /** Total debits in the entry currency. */
  total: string;
  /** Total debits in PKR: drives the approval tier. */
  totalBase: string;
  status: EntryStatus;
  /** The tier the amount needs (a level number; 1 = Owner). Set when submitted; for a draft, what it would need now. */
  requiredLevel: number | null;
  requiredApproverLabel: string | null;
  /** Approving needs "confirm again" (the PKR total is above the finance setting). */
  needsStepUp: boolean;
  /** The caller may approve or reject it now (permission, tier, not the maker). */
  canApprove: boolean;
  makerEmpId: string;
  makerName: string;
  createdAt: string;
  submittedAt: string | null;
  approvedByEmpId: string | null;
  postedAt: string | null;
  rejectedByEmpId: string | null;
  rejectedReason: string | null;
  reversalOfId: string | null;
  reversalOfNumber: string | null;
  reversedById: string | null;
  reversedByNumber: string | null;
  /**
   * Module 11 (spreadsheet corrections). The five fields are optional so an older answer or a mock can leave them out; the server
   * sends all five (null when they do not apply). `correctsId` and `correctsNumber`: the posted original that this corrected copy
   * replaces (set only on the copy a correction creates).
   */
  correctsId?: string | null;
  correctsNumber?: string | null;
  /** The corrected copy that replaces this posted entry (null until someone makes a correction). */
  correctedById?: string | null;
  correctedByNumber?: string | null;
  /** A corrected copy cannot be approved before its original's reversal is posted: the number of that reversal (null = nothing to wait for). */
  approvalWaitsForNumber?: string | null;
  /** Set when the maker finalized it alone (no second approval was needed). */
  finalizedByEmpId?: string | null;
  /** For a draft of the caller: finalizing posts it at once (false: it goes to the Director). */
  finalizesAlone?: boolean;
  /** The caller holds the Finance duty and may open this hand-made entry again to edit it (not once reversed, not in a closed month, not when bank-matched). */
  canEdit?: boolean;
  /** The caller made it and may also delete it. */
  canChange?: boolean;
  /** The records it was entered for. */
  links?: EntryLinkView[];
  lines: EntryLineView[];
  events: EntryEventView[];
  receipts: ReceiptView[];
}

export interface ReceiptView {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
}

// ----------------------------------------------------------------------------------------------------------- invoices, bills, payments

const accountRef = { accountId: uuid.optional(), accountCode: z.string().trim().regex(/^\d{4,6}$/).optional() };

export const invoiceLineSchema = z
  .object({
    description: text(300),
    quantity: z.string().trim().regex(/^\d{1,8}(\.\d{1,2})?$/, 'A quantity looks like 1 or 2.5').refine((v) => Number(v) > 0, 'The quantity must be more than zero'),
    unitPrice: moneySchema,
    ...accountRef,
  })
  .refine((l) => !(l.accountId && l.accountCode), { message: 'Give the income account of the line once' });

export const createInvoiceSchema = z
  .object({
    partyId: uuid,
    issueDate: daySchema,
    dueDate: daySchema,
    currency: currencySchema.default('PKR'),
    exchangeRate: rateSchema.optional(),
    projectId: uuid.optional(),
    /** What the invoice is for (shown on it). */
    description: optionalText(2000),
    notes: optionalText(1000),
    /** For our team only: never on the invoice or in anything sent to the customer. */
    internalNotes: financeNoteSchema.optional(),
    lines: z.array(invoiceLineSchema).min(1).max(100),
  })
  .refine((v) => v.dueDate >= v.issueDate, { message: 'The due date cannot be before the issue date', path: ['dueDate'] });

export const documentStatusSchema = z.enum(['unpaid', 'part_paid', 'paid']);
export const documentListQuerySchema = pageQuerySchema.extend({
  partyId: uuid.optional(),
  status: documentStatusSchema.or(z.literal('all')).optional(),
});

export interface InvoiceView {
  id: string;
  number: string;
  partyId: string;
  partyName: string;
  issueDate: string;
  dueDate: string;
  currency: 'PKR' | 'USD';
  exchangeRate: string;
  total: string;
  totalBase: string;
  /** Paid by POSTED payments (entry currency). */
  paid: string;
  /** Total minus everything allocated by payments that are not rejected (what can still be allocated). */
  open: string;
  /** Calculated, never stored: from the allocations of payments whose entries are posted. */
  status: 'unpaid' | 'part_paid' | 'paid';
  projectId: string | null;
  notes: string | null;
  /** For our team only; null when there is none. */
  internalNotes: string | null;
  entryId: string | null;
  entryNumber: string | null;
  entryStatus: EntryStatus | null;
  lines: { lineNo: number; description: string; quantity: string; unitPrice: string; amount: string; accountId: string | null; accountCode: string }[];
  description?: string | null;
  paidOn?: string | null;
  paymentMethod?: string | null;
  ledgerEntries?: LedgerRefView[];
}

export const createBillSchema = z
  .object({
    partyId: uuid,
    billDate: daySchema,
    dueDate: daySchema,
    currency: currencySchema.default('PKR'),
    exchangeRate: rateSchema.optional(),
    ...accountRef,
    projectId: uuid.optional(),
    description: text(300),
    notes: financeNoteSchema.optional(),
    vendorRef: optionalText(80),
    total: positiveMoneySchema,
    /** The expense category, in the finance person's words. */
    category: optionalText(80),
  })
  .refine((v) => !(v.accountId && v.accountCode), { message: 'Give the expense account once', path: ['accountId'] })
  .refine((v) => v.dueDate >= v.billDate, { message: 'The due date cannot be before the bill date', path: ['dueDate'] });
/** PATCH /bills/:id: the whole bill as it should now read (a bill with payments cannot change). */
export const updateBillSchema = z
  .object({
    partyId: uuid,
    billDate: daySchema,
    dueDate: daySchema,
    description: text(300),
    notes: financeNoteSchema.optional(),
    vendorRef: optionalText(80),
    total: positiveMoneySchema,
    category: optionalText(80),
  })
  .strict()
  .refine((v) => v.dueDate >= v.billDate, { message: 'The due date cannot be before the bill date', path: ['dueDate'] });
export type UpdateBillInput = z.infer<typeof updateBillSchema>;

export interface BillView {
  id: string;
  number: string;
  partyId: string;
  partyName: string;
  vendorRef: string | null;
  billDate: string;
  dueDate: string;
  currency: 'PKR' | 'USD';
  exchangeRate: string;
  total: string;
  totalBase: string;
  paid: string;
  open: string;
  status: 'unpaid' | 'part_paid' | 'paid';
  /** null when no account was chosen (the manual workflow). */
  accountId: string | null;
  accountCode: string;
  projectId: string | null;
  description: string;
  /** A longer note; null when there is none. */
  notes: string | null;
  entryId: string | null;
  entryNumber: string | null;
  entryStatus: EntryStatus | null;
  receipts: ReceiptView[];
  category?: string | null;
  /** The latest payment: its day and how it was paid. */
  paidOn?: string | null;
  paymentMethod?: string | null;
  ledgerEntries?: LedgerRefView[];
}

// ----------------------------------------------------------------------------------------------------------- daily expenses

/** One everyday cost: what it was, how much (PKR) and the day it was spent. The invoice file is a separate, optional upload. */
export const dailyRecordTypeSchema = z.enum(['income', 'expense']);
export type DailyRecordType = z.infer<typeof dailyRecordTypeSchema>;
export const dailyPaymentStatusSchema = z.enum(['paid', 'unpaid', 'pending']);
export type DailyPaymentStatus = z.infer<typeof dailyPaymentStatusSchema>;

export const dailyExpenseSchema = z
  .object({
    date: daySchema,
    title: text(200).refine((s) => !containsCardNumber(s), CARD_NUMBER_IN_NOTE_MESSAGE),
    amount: positiveMoneySchema,
    /** Missing = expense. */
    type: dailyRecordTypeSchema.optional(),
    category: optionalText(80),
    description: financeNoteSchema.optional(),
    /** Missing = paid. */
    paymentStatus: dailyPaymentStatusSchema.optional(),
    /** The day it was paid or received; missing = the record's day, when paid. */
    paidOn: daySchema.optional(),
    paymentMethod: optionalText(40),
  })
  .strict();

export const dailyRecordListQuerySchema = z.object({
  from: daySchema,
  to: daySchema,
  type: dailyRecordTypeSchema.optional(),
  status: dailyPaymentStatusSchema.optional(),
  category: z.string().trim().max(80).optional(),
  /** Words in the title, description, category or number. */
  q: z.string().trim().max(100).optional(),
});
export type DailyRecordListQuery = z.infer<typeof dailyRecordListQuerySchema>;

export interface DailyRecordTotals {
  count: number;
  income: string;
  expense: string;
  /** Income minus expense. */
  net: string;
  /** Income already received. */
  received: string;
  /** Expenses already paid. */
  paymentsMade: string;
  /** Expenses still to pay (unpaid and pending). */
  payable: string;
  /** Income still to receive (unpaid and pending). */
  receivable: string;
}

export interface DailyRecordCategoryTotal {
  category: string;
  type: DailyRecordType;
  total: string;
}

export interface DailyRecordListView {
  from: string;
  to: string;
  items: DailyExpenseView[];
  totals: DailyRecordTotals;
}

export interface DailyRecordMonthSummary {
  month: string;
  /** The month is over, so these are its closing figures. */
  finished: boolean;
  /** The month is closed in the ledger (records can no longer change). */
  closed: boolean;
  totals: DailyRecordTotals;
  byCategory: DailyRecordCategoryTotal[];
}
export type DailyExpenseInput = z.infer<typeof dailyExpenseSchema>;

/** Adding a finished month to the books: which expense account it was, and the account the money was paid from. */
export const recordDailyExpensesSchema = z.object({ expenseAccountId: uuid, paidFromAccountId: uuid }).strict();
export type RecordDailyExpensesInput = z.infer<typeof recordDailyExpensesSchema>;

export interface DailyExpenseView {
  id: string;
  date: string;
  title: string;
  amount: string;
  /** null when no invoice was added. */
  invoice: { fileName: string; mimeType: string; sizeBytes: number } | null;
  /** The unique source reference, DR-2026-0001. */
  number: string;
  type: DailyRecordType;
  category: string | null;
  description: string | null;
  paymentStatus: DailyPaymentStatus;
  paidOn: string | null;
  paymentMethod: string | null;
  /** The journal entries it was entered in (by hand; recording never posts). */
  ledgerEntries: LedgerRefView[];
}

/**
 * open: the month is still running. ready: it is over and can be added to the books. waiting: added, the entry waits for
 * approval. recorded: in the books. In waiting and recorded the month is locked.
 */
export type DailyExpenseMonthState = 'open' | 'ready' | 'waiting' | 'recorded';

export interface DailyExpenseMonthView {
  month: string;
  state: DailyExpenseMonthState;
  total: string;
  items: DailyExpenseView[];
  /** The ledger entry of a waiting or recorded month. */
  entryId: string | null;
  entryNumber: string | null;
  /** Why the last try was rejected; the month is "ready" again then. */
  rejectedReason: string | null;
  /** Finished months (oldest first) whose expenses are not in the books yet. */
  unrecordedMonths: string[];
}

export const paymentAllocationSchema = z
  .object({ invoiceId: uuid.optional(), billId: uuid.optional(), amount: positiveMoneySchema })
  .refine((a) => !!a.invoiceId !== !!a.billId, { message: 'An allocation is for one invoice or one bill' });

export const createPaymentSchema = z.object({
  direction: z.enum(['received', 'made']),
  partyId: uuid,
  /** Optional: only needed when the server posts payments by itself. */
  bankAccountId: uuid.optional(),
  paymentDate: daySchema,
  amount: positiveMoneySchema,
  /** USD bank accounts only. Missing = the saved rate for the payment date. */
  exchangeRate: rateSchema.optional(),
  method: optionalText(40),
  reference: optionalText(80),
  notes: financeNoteSchema.optional(),
  projectId: uuid.optional(),
  allocations: z.array(paymentAllocationSchema).max(50).default([]),
});

export interface PaymentView {
  id: string;
  direction: 'received' | 'made';
  partyId: string;
  partyName: string;
  /** null for a payment recorded without a bank account (the manual workflow). */
  bankAccountId: string | null;
  bankAccountName: string;
  paymentDate: string;
  currency: 'PKR' | 'USD';
  exchangeRate: string;
  amount: string;
  method: string | null;
  reference: string | null;
  /** A longer note; null when there is none. */
  notes: string | null;
  entryId: string | null;
  entryNumber: string | null;
  entryStatus: EntryStatus | null;
  allocations: { invoiceId: string | null; billId: string | null; documentNumber: string; amount: string }[];
}

export const createTransferSchema = z
  .object({
    fromAccountId: uuid,
    toAccountId: uuid,
    date: daySchema,
    /** In the FROM account's currency. */
    amount: positiveMoneySchema,
    /** Different currencies: the amount that arrived, in the TO account's currency. */
    toAmount: positiveMoneySchema.optional(),
    /** Same-currency USD transfers: PKR per 1 USD (missing = the saved rate for the date). */
    exchangeRate: rateSchema.optional(),
    description: optionalText(300),
  })
  .refine((v) => v.fromAccountId !== v.toAccountId, { message: 'Choose two different accounts', path: ['toAccountId'] });

// ----------------------------------------------------------------------------------------------------------- bank reconciliation

export const statementQuerySchema = z.object({ bankAccountId: uuid, month: monthSchema });
export const matchLineSchema = z.object({ journalLineId: uuid });
export const autoMatchSchema = z.object({ bankAccountId: uuid, month: monthSchema });
export const statementEntrySchema = z.object({
  counterAccountId: uuid,
  description: optionalText(300),
  partyId: uuid.optional(),
  submit: z.boolean().optional(),
});

export interface StatementImportResult {
  importId: string;
  lineCount: number;
}

export interface LedgerBankLineView {
  journalLineId: string;
  entryId: string;
  entryNumber: string;
  date: string;
  description: string;
  /** Signed, in the bank account's currency: positive = money in. */
  amount: string;
  matched: boolean;
}

export interface StatementLineView {
  id: string;
  importId: string;
  lineNo: number;
  date: string;
  description: string;
  reference: string | null;
  /** Signed, in the bank account's currency: positive = money in. */
  amount: string;
  matchedJournalLineId: string | null;
  matchedEntryId: string | null;
  matchedEntryNumber: string | null;
  /** Posted ledger lines on this bank account with the same signed amount within 3 days, not yet matched. */
  suggestions: LedgerBankLineView[];
}

export interface ReconciliationView {
  bankAccountId: string;
  month: string;
  statement: StatementLineView[];
  ledger: LedgerBankLineView[];
  /** Statement lines with no match and no suggestion: money the ledger does not know about yet. */
  missingInLedger: StatementLineView[];
  /** Posted ledger lines in the month that no statement line matches. */
  missingInBank: LedgerBankLineView[];
}

// ----------------------------------------------------------------------------------------------------------- periods, revaluation

export const revaluationSchema = z.object({ rate: rateSchema.optional() });
export const reopenSchema = z.object({ reason: decisionReasonSchema });

/** daily_expenses is listed only for a month that has daily expenses. */
export type ChecklistKey = 'entries_posted' | 'bank_reconciled' | 'payroll_posted' | 'usd_revalued' | 'trial_balance' | 'daily_expenses';
export interface CloseChecklistItemView {
  key: ChecklistKey;
  label: string;
  done: boolean;
  detail: string;
}

export interface PeriodView {
  month: string;
  /** "reopened" = open again after having been closed (shown, from the period history). */
  status: 'open' | 'closing' | 'closed' | 'reopened';
  checklist: CloseChecklistItemView[];
  closeRequestedByEmpId: string | null;
  closeRequestedAt: string | null;
  closedByEmpId: string | null;
  closedAt: string | null;
  /** A longer note about the month and its close; null when there is none. */
  notes: string | null;
  /** The caller may approve or reject the close request now. */
  canApproveClose: boolean;
  events: { at: string; action: string; byEmpId: string; reason: string | null }[];
}

export interface RevaluationPreviewView {
  month: string;
  date: string;
  rate: string;
  rows: { accountId: string; code: string; name: string; foreign: string; bookBase: string; revaluedBase: string; difference: string }[];
  /** Net gain (+) or loss (-) in PKR. */
  total: string;
  existingEntryId: string | null;
  existingEntryNumber: string | null;
  existingEntryStatus: EntryStatus | null;
}

// ----------------------------------------------------------------------------------------------------------- settings

/** PUT /settings/finance (the Director, decision D26): the "confirm again" amount, the amount above which the Owner is told, the finance year. */
export const financeSettingsSchema = z.object({
  stepUpAbove: moneySchema,
  ownerNotifyAbove: moneySchema,
  financeYearStartMonth: z.number().int().min(1).max(12),
  reason: decisionReasonSchema,
});
export interface FinanceSettingsView {
  stepUpAbove: string;
  ownerNotifyAbove: string;
  financeYearStartMonth: number;
}

// ----------------------------------------------------------------------------------------------------------- reports

export const reportRangeQuerySchema = z.object({ from: daySchema, to: daySchema }).refine((v) => v.from <= v.to, { message: 'The range ends before it starts' });
export const generalLedgerQuerySchema = z
  .object({ accountId: uuid, from: daySchema, to: daySchema })
  .refine((v) => v.from <= v.to, { message: 'The range ends before it starts' });

export interface TrialBalanceView {
  date: string;
  rows: { accountId: string; code: string; name: string; group: AccountGroup; debit: string; credit: string }[];
  totalDebit: string;
  totalCredit: string;
  balanced: boolean;
}

export interface GeneralLedgerView {
  accountId: string;
  code: string;
  name: string;
  from: string;
  to: string;
  opening: string;
  lines: { date: string; entryId: string; entryNumber: string; description: string; debit: string; credit: string; balance: string }[];
  closing: string;
}

export interface AgingView {
  date: string;
  buckets: { label: '0-30' | '31-60' | '61-90' | '90+'; amount: string; count: number }[];
  items: { id: string; number: string; partyId: string; partyName: string; issueDate: string; dueDate: string; ageDays: number; bucket: string; currency: 'PKR' | 'USD'; open: string; openBase: string }[];
  total: string;
}

export interface BillsDueView {
  date: string;
  items: { id: string; number: string; partyId: string; partyName: string; dueDate: string; overdueDays: number; currency: 'PKR' | 'USD'; open: string; openBase: string }[];
  total: string;
}

export interface ProfitView {
  from: string;
  to: string;
  rows: { id: string | null; label: string; income: string; expense: string; profit: string }[];
}
