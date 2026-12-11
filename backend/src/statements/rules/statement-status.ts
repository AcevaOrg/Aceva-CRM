/**
 * Which version of a statement is shown, and may it be marked final (Module 10, design 4.13 and 4.14, rules R15 to R17).
 * Pure: no Nest, no Prisma, no database. The service reads the rows and hands plain facts in; this file decides.
 *
 * resolveSource (design 4.13)
 *   1. The range is exactly one whole calendar month, that month is `closed`, and the snapshot of its CURRENT close exists (the
 *      version equal to the number of `close_approved` events): `snapshot`. If the month is closed but that snapshot is not there
 *      yet (the consumer is a few seconds behind): `live` with a notice.
 *   2. Otherwise a final exists for the same type, `from` and `to`, every month of the range is closed now, and no `reopened` or
 *      `close_approved` event of any month in the range is later than its `markedAt` (see `staleFinal`): `final`.
 *   3. Otherwise `live` (status `draft`). A snapshot or a final that a reopen made out of date is named in a `notice`.
 *   With an explicit `version` (an old snapshot opened on purpose) the answer is that snapshot, marked `superseded` when a later
 *   close or a reopen replaced it, or `version_not_found` (the service answers 404).
 *   The five statements only: a report (trial balance and the rest) is always `live`.
 *
 * finalEligibility: not one of the five statements gives `not_a_statement`; a whole-month range whose month is closed gives
 * `already_snapshot` (the month's snapshot is already the fixed record); a month of the range that is not `closed` gives
 * `period_not_closed` (with the list of months); a failing check gives `checks_failed`; a valid final that is already there gives
 * `already_final`; otherwise ok. The Director's authority (`finance.close_approve`) is the controller's business, not this file's.
 *
 * Times are ISO instants (as the database returns them); the days shown in notices are Pakistan days.
 */
import { FINANCIAL_STATEMENT_TYPES, type FinancialStatementType } from '@aceva/contracts';
import { pkDate } from '../../common/pakistan-time';
import { dayLabel, monthLabel } from './statement-labels';
import { monthsInRange, wholeMonthSpan } from './statement-compare';

export type PeriodStatus = 'open' | 'closing' | 'closed';

/** One row of `finance_period_events`: `close_requested`, `close_approved`, `close_rejected` or `reopened`. */
export interface PeriodEventFact {
  action: string;
  /** ISO instant. */
  at: string;
}

/** A month of `finance_periods` with its events. A month with no row is treated as open with no events. */
export interface PeriodFact {
  month: string;
  status: PeriodStatus;
  events: readonly PeriodEventFact[];
}

/** A stored month snapshot, as far as the decision needs it. */
export interface SnapshotFact {
  month: string;
  version: number;
  type: FinancialStatementType;
  /** ISO instant. */
  createdAt: string;
}

/** A statement the Director marked final. */
export interface FinalFact {
  type: FinancialStatementType;
  from: string;
  to: string;
  /** ISO instant. */
  markedAt: string;
  markedByEmpId: string | null;
}

/* ------------------------------------------------------------------ helpers */

/** The statements that can have a snapshot or a final. */
export function isStatementType(type: string): type is FinancialStatementType {
  return (FINANCIAL_STATEMENT_TYPES as readonly string[]).includes(type);
}

const at = (instant: string): number => Date.parse(instant);
const dayOfInstant = (instant: string): string => dayLabel(pkDate(new Date(instant)));

function periodOf(periods: readonly PeriodFact[], month: string): PeriodFact {
  return periods.find((p) => p.month === month) ?? { month, status: 'open', events: [] };
}

function sortedEvents(period: PeriodFact, action: string): PeriodEventFact[] {
  return period.events.filter((e) => e.action === action).sort((a, b) => at(a.at) - at(b.at));
}

/** R17: the number of `close_approved` events of the month (1 for the first close, 2 after a reopen and a second close). */
export function closeNumber(events: readonly PeriodEventFact[]): number {
  return events.filter((e) => e.action === 'close_approved').length;
}

/** The last `reopened` event of a month, if any. */
function lastReopen(period: PeriodFact): PeriodEventFact | undefined {
  const all = sortedEvents(period, 'reopened');
  return all[all.length - 1];
}

/** Why a final no longer stands: a month of the range was reopened after it was marked (`reopened`), or the books changed under it in a way the event times alone do not show (`changed`). */
export interface StaleFinal {
  month: string;
  /** ISO instant of the reopen (`reopened`), or of the evidence (`changed`). */
  at: string;
  kind: 'reopened' | 'changed';
}

/**
 * Whether a final marked at `markedAt` for `months` is out of date; null when it still stands. A final stands only while EVERY month
 * of its range is closed now AND no `reopened` or `close_approved` event of those months is later than `markedAt`.
 *
 * Event times are the start of the transaction that wrote them, not the moment the change took effect. A reopen that began before the
 * mark but waited for the mark's lock on the month is stamped EARLIER than the mark although it took effect after it, so "no reopen
 * later than the mark" alone would let that final survive. Such a reopen leaves the month open, and the next close writes a
 * `close_approved` event that IS later than the mark: this rule catches both (open now, or closed again after the mark).
 * `kind` is `reopened` when an event says so (the notice then names its day), else `changed`.
 */
export function staleFinal(periods: readonly PeriodFact[], months: readonly string[], markedAtInstant: string): StaleFinal | null {
  const marked = at(markedAtInstant);
  const reopens: StaleFinal[] = [];
  const others: StaleFinal[] = [];
  for (const month of months) {
    const period = periodOf(periods, month);
    for (const e of period.events) {
      if (at(e.at) <= marked) continue;
      if (e.action === 'reopened') reopens.push({ month, at: e.at, kind: 'reopened' });
      else if (e.action === 'close_approved') others.push({ month, at: e.at, kind: 'changed' });
    }
    if (period.status !== 'closed') others.push({ month, at: lastReopen(period)?.at ?? markedAtInstant, kind: 'changed' });
  }
  const latest = (list: readonly StaleFinal[]): StaleFinal | null => list.reduce<StaleFinal | null>((best, x) => (best === null || at(x.at) > at(best.at) ? x : best), null);
  return latest(reopens) ?? latest(others);
}

/* ------------------------------------------------------------------ one snapshot version */

/**
 * `current` and `supersededAt` of one snapshot version of a month (`GET /statements/snapshots/:month`). Version n belongs to the
 * n-th `close_approved` event; it is superseded at the first reopen after that event. It is current when the month is closed now
 * and n is the number of closes.
 */
export function snapshotVersionState(period: PeriodFact, version: number): { current: boolean; supersededAt: string | null } {
  const closeAt = sortedEvents(period, 'close_approved')[version - 1]?.at;
  const reopened = closeAt === undefined ? undefined : sortedEvents(period, 'reopened').find((e) => at(e.at) > at(closeAt));
  return { current: period.status === 'closed' && version === closeNumber(period.events), supersededAt: reopened?.at ?? null };
}

/* ------------------------------------------------------------------ resolveSource */

export type SourceDecision =
  | { source: 'snapshot'; status: 'snapshot'; month: string; version: number; superseded: boolean; snapshotAt: string; notice?: string }
  | { source: 'final'; status: 'final'; final: FinalFact; notice?: string }
  | { source: 'live'; status: 'draft'; notice?: string }
  /** An explicit `version` that does not exist (or a range that cannot have one): the service answers 404. */
  | { source: 'version_not_found'; status: 'draft' };

export interface ResolveSourceInput {
  type: string;
  from: string;
  to: string;
  periods: readonly PeriodFact[];
  snapshots: readonly SnapshotFact[];
  finals: readonly FinalFact[];
  /** A snapshot version asked for by number. */
  version?: number;
}

export const SNAPSHOT_PENDING_NOTICE = 'The closed-month snapshot is still being prepared';

function reopenedNotice(month: string, reopenedAt: string, snapshot: SnapshotFact): string {
  return (
    `${monthLabel(month)} was reopened on ${dayOfInstant(reopenedAt)}. The snapshot of ${dayOfInstant(snapshot.createdAt)} (version ${snapshot.version}) ` +
    'is kept for the record; these figures are live until the month is closed again.'
  );
}

function finalSupersededNotice(final: FinalFact, stale: StaleFinal): string {
  const when = stale.kind === 'reopened' ? `on ${dayOfInstant(stale.at)}` : 'around that time';
  return (
    `This range was marked final on ${dayOfInstant(final.markedAt)}, but ${monthLabel(stale.month)} was reopened ${when}. ` +
    'These figures are live until every month is closed again and the statement is marked final again.'
  );
}

export function resolveSource(input: ResolveSourceInput): SourceDecision {
  const { type, from, to, periods, snapshots, finals, version } = input;
  const live = (notice?: string): SourceDecision => (notice === undefined ? { source: 'live', status: 'draft' } : { source: 'live', status: 'draft', notice });
  if (!isStatementType(type)) return live();

  const span = wholeMonthSpan(from, to);
  const month = span !== null && span.count === 1 ? span.firstMonth : null;
  const period = month === null ? null : periodOf(periods, month);

  // An old version asked for by number: only a whole month has snapshots.
  if (version !== undefined) {
    const found = month === null ? undefined : snapshots.find((s) => s.month === month && s.version === version && s.type === type);
    if (month === null || period === null || found === undefined) return { source: 'version_not_found', status: 'draft' };
    const state = snapshotVersionState(period, version);
    const decision: SourceDecision = { source: 'snapshot', status: 'snapshot', month, version, superseded: !state.current, snapshotAt: found.createdAt };
    if (state.supersededAt !== null) {
      decision.notice = `This is version ${version} of ${monthLabel(month)}, taken on ${dayOfInstant(found.createdAt)}. The month was reopened on ${dayOfInstant(state.supersededAt)}, so it is kept for the record only.`;
    } else if (!state.current) {
      decision.notice = `This is version ${version} of ${monthLabel(month)}, taken on ${dayOfInstant(found.createdAt)}. A later close replaced it.`;
    }
    return decision;
  }

  // 1. One whole month.
  if (month !== null && period !== null) {
    if (period.status === 'closed') {
      const current = snapshots.find((s) => s.month === month && s.version === closeNumber(period.events) && s.type === type);
      if (current) return { source: 'snapshot', status: 'snapshot', month, version: current.version, superseded: false, snapshotAt: current.createdAt };
      return live(SNAPSHOT_PENDING_NOTICE);
    }
    // Reopened and not closed again: the old snapshot is kept for the record, the figures are live.
    const kept = snapshots.filter((s) => s.month === month && s.type === type).sort((a, b) => b.version - a.version)[0];
    const reopened = lastReopen(period);
    if (kept !== undefined && reopened !== undefined) return live(reopenedNotice(month, reopened.at, kept));
  }

  // 2. A final for exactly this range that no reopen has made out of date (every month closed now, no reopen or close after the mark).
  const months = monthsInRange(from, to);
  const candidates = finals.filter((f) => f.type === type && f.from === from && f.to === to).sort((a, b) => at(b.markedAt) - at(a.markedAt));
  const valid = candidates.find((f) => staleFinal(periods, months, f.markedAt) === null);
  if (valid !== undefined) return { source: 'final', status: 'final', final: valid };

  // 3. Live. Say so when a final was made out of date by a reopen.
  if (candidates.length > 0) {
    const newest = candidates[0];
    const stale = staleFinal(periods, months, newest.markedAt);
    if (stale !== null) return live(finalSupersededNotice(newest, stale));
  }
  return live();
}

/* ------------------------------------------------------------------ finalEligibility */

export type FinalEligibility =
  | { ok: true }
  | { ok: false; code: 'not_a_statement' | 'already_snapshot' | 'already_final' }
  | { ok: false; code: 'period_not_closed'; months: string[] }
  | { ok: false; code: 'checks_failed'; failedChecks: string[] };

export interface FinalEligibilityInput {
  type: string;
  from: string;
  to: string;
  periods: readonly PeriodFact[];
  /** The statement's own checks (internal or contract shape: only `label` and `pass` are read). */
  checks: ReadonlyArray<{ label: string; pass: boolean }>;
  finals: readonly FinalFact[];
}

export function finalEligibility(input: FinalEligibilityInput): FinalEligibility {
  const { type, from, to, periods, checks, finals } = input;
  if (!isStatementType(type)) return { ok: false, code: 'not_a_statement' };

  const span = wholeMonthSpan(from, to);
  if (span !== null && span.count === 1 && periodOf(periods, span.firstMonth).status === 'closed') return { ok: false, code: 'already_snapshot' };

  const months = monthsInRange(from, to);
  const notClosed = months.filter((m) => periodOf(periods, m).status !== 'closed');
  if (notClosed.length > 0) return { ok: false, code: 'period_not_closed', months: notClosed };

  const failed = checks.filter((c) => !c.pass).map((c) => c.label);
  if (failed.length > 0) return { ok: false, code: 'checks_failed', failedChecks: failed };

  const valid = finals.some((f) => f.type === type && f.from === from && f.to === to && staleFinal(periods, months, f.markedAt) === null);
  if (valid) return { ok: false, code: 'already_final' };
  return { ok: true };
}
