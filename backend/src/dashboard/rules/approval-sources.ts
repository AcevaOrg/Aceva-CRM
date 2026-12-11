/**
 * The read-only approval sources of the Home dashboard (Module 12 part D; design 5.4). Pure: no Nest, no Prisma, no database.
 *
 * The approvals inbox (`GET /approvals`, `GET /approvals/oversight`) knew tasks and performance only. The Home "approvals" and
 * "oversight" widgets need everything, so five more types are listed there: leave, attendance corrections, journal entries, payroll runs
 * and month closes. They are READ ONLY: each is decided in its own module (the module's own endpoints stay the way to decide), so
 * `decide` through the inbox answers `409 decide_in_module` with the link of that module's own screen.
 *
 * What lives here: the screen link of each type, the text of the answer, the rule "who waits for whom" for payroll, journal entries and
 * month close (the owning service's own rule, written once), small text helpers, and the counting of the widgets.
 * Leave and corrections already say who must decide (`canDecide`, the approver of the chain); journal entries and month closes are
 * asked from their services (`awaitingMe`, `canApproveClose`).
 */
import type { ApprovalItemView, ApprovalTypeName } from '@aceva/contracts';

/** The five types the dashboard module lists. */
export const DASHBOARD_APPROVAL_TYPES = ['leave', 'attendance_correction', 'journal_entry', 'payroll', 'month_close'] as const;
export type DashboardApprovalType = (typeof DASHBOARD_APPROVAL_TYPES)[number];

/** The screen where each type is decided, and its name in the sentence of the refusal. */
export const APPROVAL_SCREENS: Readonly<Record<DashboardApprovalType, { href: string; screen: string }>> = {
  leave: { href: '/leave?tab=approvals', screen: 'Leave' },
  attendance_correction: { href: '/attendance?tab=corrections', screen: 'Attendance' },
  journal_entry: { href: '/finance/ledger', screen: 'the ledger' },
  payroll: { href: '/payroll', screen: 'Payroll' },
  month_close: { href: '/finance/close', screen: 'Month close' },
};

const SAFE_REF = /^[A-Za-z0-9-]{1,100}$/;

/**
 * The screen of one item: a journal entry and a payroll run open their own page, the others open the module's list. A reference that is
 * not a plain id (letters, digits, dashes) never goes into a link.
 */
export function approvalHref(type: DashboardApprovalType, refId?: string): string {
  if (refId !== undefined && SAFE_REF.test(refId)) {
    if (type === 'journal_entry') return `/finance/ledger/${refId}`;
    if (type === 'payroll') return `/payroll/runs/${refId}`;
  }
  return APPROVAL_SCREENS[type].href;
}

export interface DecideInModuleBody {
  statusCode: 409;
  code: 'decide_in_module';
  message: string;
  /** The module's own screen. */
  href: string;
}

/** The body of the 409 that `decide()` throws: the item is decided where its module lives, never through the inbox. */
export function decideInModuleBody(type: DashboardApprovalType, refId?: string): DecideInModuleBody {
  return { statusCode: 409, code: 'decide_in_module', message: `This is decided in ${APPROVAL_SCREENS[type].screen}. Open it there.`, href: approvalHref(type, refId) };
}

/** `text` cut to `max` characters with an ellipsis; one line (control characters and line breaks become spaces). */
export function clipText(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const oneLine = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, Math.max(0, max - 1)).trimEnd()}…` : oneLine;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** `2027-05-04` becomes `4 May 2027`; anything else is returned as it is. */
export function formatDayText(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${Number(match[3])} ${month} ${match[1]}` : day;
}

/** `2027-05-04` to `2027-05-04` is one day; a range reads `4 May 2027 – 7 May 2027`. */
export function formatRangeText(from: string, to: string): string {
  return from === to ? formatDayText(from) : `${formatDayText(from)} – ${formatDayText(to)}`;
}

/** `2026-11` becomes `November 2026`. */
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;
export function formatMonthText(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  const name = match ? MONTH_NAMES[Number(match[2]) - 1] : undefined;
  return match && name ? `${name} ${match[1]}` : month;
}

/** The Emp-IDs of the two people who can hold a decision: the Director and the Owner (null when nobody holds the role). */
export interface DecisionHolders {
  director: string | null;
  owner: string | null;
}

/**
 * Journal entry: who must decide it. The approver depends on the maker alone and is stored at submit (`requiredLevel`): the Director
 * (level 2), or the Owner (level 1) for an entry the Director made. An entry without a stored level is the Director's (journal rule).
 */
export function journalWaitingFor(requiredLevel: number | null, holders: DecisionHolders): string | null {
  return requiredLevel === 1 ? holders.owner : holders.director;
}

/** A payroll run as the approval rules see it. `preparerLevel` is the level number of the person who prepared it (1 to 5, null unknown). */
export interface PayrollWaitFacts {
  stage: string;
  preparerEmpId: string | null;
  preparerLevel: number | null;
  reviewerEmpId: string | null;
}

export const PAYROLL_WAITING_STAGES: readonly string[] = ['prepared', 'reviewed'];

export function payrollIsWaiting(run: Pick<PayrollWaitFacts, 'stage'>): boolean {
  return PAYROLL_WAITING_STAGES.includes(run.stage);
}

/**
 * Payroll: who must decide a waiting run. Decision D26: the Owner decides only a run the Director prepared (the Director cannot decide
 * their own); the Director decides every other run.
 */
export function payrollWaitingFor(run: PayrollWaitFacts, holders: DecisionHolders): string | null {
  if (!payrollIsWaiting(run)) return null;
  return run.preparerLevel === 2 ? holders.owner : holders.director;
}

/**
 * Payroll: does this run wait for THIS person (the rule of `PayrollRunsService.approve`)? A waiting run (prepared, or reviewed before
 * D25), the person holds `payroll.approve`, did not prepare or review it, and, when the person is the Owner, the Director prepared it.
 */
export function payrollWaitsFor(run: PayrollWaitFacts, actor: { empId: string; level: number; canApprove: boolean }): boolean {
  if (!actor.canApprove || !payrollIsWaiting(run)) return false;
  if (run.preparerEmpId === actor.empId || run.reviewerEmpId === actor.empId) return false;
  if (actor.level === 1) return run.preparerLevel === 2;
  return true;
}

/** Month close: the Director approves it, never the person who ran it. Null when the Director ran it (nobody else holds the right). */
export function monthCloseWaitingFor(requestedBy: string | null, holders: DecisionHolders): string | null {
  if (!holders.director || holders.director === requestedBy) return null;
  return holders.director;
}

/** Leave: the chain step that is waiting names who must decide. */
export function leaveWaitingFor(chain: ReadonlyArray<{ state: string; approverEmpId: string | null }>): string | null {
  const waiting = chain.find((step) => step.state === 'waiting' || step.state === 'pending');
  return waiting?.approverEmpId ?? null;
}

/**
 * An item belongs in an OVERSIGHT list when somebody else must decide it and that person is BELOW the viewer (the Owner sees what waits
 * for the Director; the Director sees what waits for the CTO). The viewer's own items are never in the oversight list.
 */
export function inOversight(waitingFor: string | null, viewerEmpId: string, below: ReadonlySet<string>): boolean {
  return waitingFor !== null && waitingFor !== viewerEmpId && below.has(waitingFor);
}

// ------------------------------------------------------------------------------------------------------------- the widgets' counts

/** The counts of a list by type, in the order the types first appear. Only types that occur are present. */
export function countByType(items: ReadonlyArray<Pick<ApprovalItemView, 'type'>>): Partial<Record<ApprovalTypeName, number>> {
  const counts: Partial<Record<ApprovalTypeName, number>> = {};
  for (const item of items) counts[item.type] = (counts[item.type] ?? 0) + 1;
  return counts;
}

/** The oldest first (the inbox already sorts that way; this keeps the widgets right when a list comes from somewhere else). */
export function oldestFirst<T extends { createdAt: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
