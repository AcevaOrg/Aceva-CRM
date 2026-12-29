import { Injectable } from '@nestjs/common';
import type {
  CreatePayrollMonthRequest,
  MyPayslipView,
  PayPayrollRequest,
  PayrollLineView,
  PayrollMonthDetailView,
  PayrollMonthListItemView,
  PayrollMonthStatus,
  PayrollMonthView,
  PayrollPayMethod,
  PayrollPaymentView,
  PayrollPersonRef,
  PayrollSalaryRowView,
  PayrollTotalsView,
  UpdatePayrollLineRequest,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import { AttendancePayrollPort } from '../attendance/attendance-payroll.port';
import type { RequestInfo } from '../access/decorators';
import { Clock } from '../common/clock';
import { isUniqueViolation } from '../common/db-rules';
import { dec, money } from '../common/money';
import { dayOf, dbDate, firstDayOfMonth, lastDayOfMonth, monthOf, pkDate } from '../common/pakistan-time';
import type { Prisma, PayrollLine, PayrollRun } from '../generated/prisma/client';
import { OutboxService } from '../events/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { FinalSettlementService } from './final-settlement.service';
import { badRequest, conflict, employedInMonthWhere, iso, notFound, peopleByIds, type Db } from './payroll-common';
import { EMPTY_TOTALS, lineFigures, totalsOf, totalsView, type Totals } from './payroll-calc';

const LINE_INCLUDE = {
  employee: { select: { empId: true, fullName: true, designation: true, department: { select: { name: true } } } },
  payment: true,
} satisfies Prisma.PayrollLineInclude;

export type LineRow = Prisma.PayrollLineGetPayload<{ include: typeof LINE_INCLUDE }>;

/** A month is open while its run is a draft (or an old "calculated" run); anything later is locked. */
export const isOpenStage = (stage: string): boolean => stage === 'draft' || stage === 'calculated';

/**
 * Fixed salary payroll (one run per month). Open month: lines can be edited. Locked month: lines are frozen by the database and
 * salaries are marked paid in a separate table. Nothing here posts to the ledger: Finance makes any salary entry by hand.
 */
@Injectable()
export class PayrollMonthsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settlements: FinalSettlementService,
    private readonly outbox: OutboxService,
    private readonly clock: Clock,
    private readonly attendance: AttendancePayrollPort,
  ) {}

  // ============================================================================================================ reading

  /** Every month that has a payroll, newest first, with its status and totals. */
  async list(): Promise<PayrollMonthListItemView[]> {
    const runs = await this.prisma.payrollRun.findMany({ orderBy: { month: 'desc' } });
    if (!runs.length) return [];
    const lines = await this.prisma.payrollLine.findMany({
      where: { runId: { in: runs.map((r) => r.id) } },
      select: { runId: true, baseSalary: true, advanceDeduction: true, tax: true, otherDeductions: true, payment: { select: { id: true } } },
    });
    return runs.map((run) => {
      const own = lines.filter((l) => l.runId === run.id);
      const totals = totalsOf(own.map((l) => ({ fixedSalary: l.baseSalary, advance: l.advanceDeduction, tax: l.tax, other: l.otherDeductions, paid: !!l.payment })));
      return { month: run.month, number: run.number, status: this.statusOf(run, totals) as Exclude<PayrollMonthStatus, 'none'>, totals: totalsView(totals) };
    });
  }

  /** One month with every line. A sensitive view: audited (without any amount). */
  async detail(actor: Actor, month: string, client: RequestInfo): Promise<PayrollMonthDetailView> {
    const view = await this.detailOf(month);
    if (view.status !== 'none') {
      await this.audit.record({ actorId: actor.id, action: 'payroll.run.viewed', targetType: 'payroll_run', targetId: view.number, details: { month, lines: view.lines.length }, ...client });
    }
    return view;
  }

  /** Everyone's fixed salary, for the salary details tab. A sensitive view: audited. */
  async salaries(actor: Actor, client: RequestInfo): Promise<PayrollSalaryRowView[]> {
    const people = await this.prisma.employee.findMany({
      where: { status: { not: 'left' } },
      select: { empId: true, fullName: true, designation: true, status: true, department: { select: { name: true } }, pay: { select: { baseSalary: true } } },
      orderBy: { empId: 'asc' },
    });
    await this.audit.record({ actorId: actor.id, action: 'payroll.salaries.viewed', targetType: 'payroll', targetId: 'salaries', details: { people: people.length }, ...client });
    return people.map((p) => ({
      empId: p.empId,
      name: p.fullName,
      designation: p.designation,
      department: p.department.name,
      employeeStatus: p.status,
      fixedSalary: p.pay && dec(p.pay.baseSalary).gt(0) ? money(p.pay.baseSalary) : null,
    }));
  }

  /** The signed-in person's own payslips: one per locked month they are in, newest first. */
  async mine(actor: Actor): Promise<MyPayslipView[]> {
    const lines = await this.prisma.payrollLine.findMany({
      where: { employeeId: actor.id, run: { stage: { notIn: ['draft', 'calculated'] } } },
      include: { run: { select: { month: true } }, payment: { select: { paidOn: true } } },
      orderBy: { run: { month: 'desc' } },
    });
    return lines.map((l) => ({ lineId: l.id, month: l.run.month, net: money(l.net), status: l.payment ? 'paid' : 'locked', paidOn: l.payment ? dayOf(l.payment.paidOn) : null }));
  }

  /** What the home page shows: where the newest month stands. No amount, no name. */
  async newestForWidget(): Promise<{ id: string; number: string; month: string; stage: string; paid: boolean; headcount: number; next: { action: string | null; label: string } } | null> {
    const run = await this.prisma.payrollRun.findFirst({ orderBy: { month: 'desc' } });
    if (!run) return null;
    const lines = await this.prisma.payrollLine.findMany({ where: { runId: run.id }, select: { payment: { select: { id: true } } } });
    const paid = lines.length > 0 && lines.every((l) => !!l.payment);
    const open = isOpenStage(run.stage);
    return {
      id: run.id,
      number: run.number,
      month: run.month,
      stage: open ? 'draft' : 'approved',
      paid,
      headcount: lines.length,
      next: open
        ? { action: 'prepare', label: 'Fill in the optional deductions, then lock the month' }
        : paid
          ? { action: null, label: 'Every salary is marked paid' }
          : { action: 'mark_paid', label: 'Mark the salaries as paid' },
    };
  }

  // ============================================================================================================ month controls

  /** Opens a month: one line per employee who has a fixed salary and worked at some point in it. */
  async create(actor: Actor, dto: CreatePayrollMonthRequest, client: RequestInfo): Promise<PayrollMonthDetailView> {
    const month = dto.month;
    if (month > monthOf(pkDate(this.clock.now()))) badRequest('future_month', 'Payroll can only be opened for this month or an earlier one');
    if (await this.prisma.payrollRun.findUnique({ where: { month } })) conflict('month_exists', `There is already a payroll for ${month}`);
    const eligible = await this.eligible(this.prisma, month);
    if (!eligible.length) conflict('no_salaries', 'No employee has a fixed monthly salary yet. Set the salaries under Salary details first');
    const hours = await this.hoursOf(month, eligible.map((e) => e.id));
    await this.prisma
      .$transaction(async (tx) => {
        const run = await tx.payrollRun.create({ data: { number: `PR-${month}`, month, createdBy: actor.id, updatedBy: actor.id } });
        await tx.payrollLine.createMany({ data: eligible.map((e) => newLine(run.id, e.id, e.pay!.baseSalary, hours.get(e.id))) });
        await this.audit.record({ actorId: actor.id, action: 'payroll.month.created', targetType: 'payroll_run', targetId: run.number, details: { month, employees: eligible.length }, ...client }, tx);
      })
      .catch((e: unknown) => (isUniqueViolation(e) ? conflict('month_exists', `There is already a payroll for ${month}`) : Promise.reject(e)));
    return this.detailOf(month);
  }

  /** Open month only: adds employees who are missing and brings each line's fixed salary up to what People holds today. */
  async refresh(actor: Actor, month: string, client: RequestInfo): Promise<PayrollMonthDetailView> {
    // A cheap check first, so a locked or missing month answers before the month's attendance is read (checked again below).
    await this.requireOpen(this.prisma, month);
    const hours = await this.hoursOf(month, await this.employeeIdsFor(month, true));
    await this.prisma
      .$transaction(async (tx) => {
        const run = await this.requireOpen(tx, month);
        const eligible = await this.eligible(tx, month);
        const lines = await tx.payrollLine.findMany({ where: { runId: run.id } });
        const have = new Map(lines.map((l) => [l.employeeId, l]));
        const add = eligible.filter((e) => !have.has(e.id));
        let changed = 0;
        for (const e of eligible) {
          const line = have.get(e.id);
          if (!line || dec(line.baseSalary).equals(dec(e.pay!.baseSalary))) continue;
          const f = lineFigures({ fixedSalary: e.pay!.baseSalary, advance: line.advanceDeduction, tax: line.tax, other: line.otherDeductions });
          if (f.net.isNegative()) conflict('negative_net', `The new fixed salary of ${e.empId} is lower than the deductions on the line. Lower the deductions first`, { empId: e.empId });
          await tx.payrollLine.update({ where: { id: line.id }, data: { baseSalary: f.fixedSalary, net: f.net } });
          changed += 1;
        }
        await this.writeHours(tx, lines, hours);
        if (add.length) await tx.payrollLine.createMany({ data: add.map((e) => newLine(run.id, e.id, e.pay!.baseSalary, hours.get(e.id))) });
        await this.audit.record({ actorId: actor.id, action: 'payroll.month.refreshed', targetType: 'payroll_run', targetId: run.number, details: { month, added: add.length, salariesUpdated: changed }, ...client }, tx);
      })
      .catch(rethrowLocked);
    return this.detailOf(month);
  }

  /** Freezes the month. Needs at least one line. The database then refuses any change to the lines. */
  async lock(actor: Actor, month: string, client: RequestInfo): Promise<PayrollMonthDetailView> {
    await this.settlements.consume();
    await this.requireOpen(this.prisma, month); // the cheap check first, as in refresh
    const hours = await this.hoursOf(month, await this.employeeIdsFor(month, false));
    await this.prisma.$transaction(async (tx) => {
      const run = await this.requireOpen(tx, month);
      const lines = await tx.payrollLine.findMany({ where: { runId: run.id }, select: { id: true, employeeId: true, baseSalary: true, net: true, regularMinutes: true, additionalMinutes: true, autoCheckouts: true, employee: { select: { empId: true } } } });
      if (!lines.length) conflict('empty_month', 'This month has no employee lines to lock');
      if (lines.some((l) => dec(l.net).isNegative() || !dec(l.baseSalary).gt(0))) conflict('invalid_line', 'A line has no fixed salary or a negative net salary. Fix it first');
      // The hours are frozen with the month. They must be written while the run is still open: the database refuses any change
      // to a locked month's lines.
      await this.writeHours(tx, lines, hours);
      const now = this.clock.now();
      await tx.payrollRun.update({ where: { id: run.id }, data: { stage: 'approved', preparedBy: null, preparedAt: null, reviewedBy: null, reviewedAt: null, approvedBy: actor.id, approvedAt: now, returnedNote: null, updatedBy: actor.id } });
      await tx.finalSettlement.updateMany({
        where: { employeeId: { in: lines.map((l) => l.employeeId) }, settledAt: null, lastWorkingDay: { gte: dbDate(firstDayOfMonth(month)), lte: dbDate(lastDayOfMonth(month)) } },
        data: { settledAt: now, runId: run.id },
      });
      // Everyone in the month is told their payslip is ready (the notification names the month, never an amount).
      for (const l of lines) await this.outbox.emit({ type: 'payslip.issued', actor: actor.empId, payload: { empId: l.employee.empId, month } }, tx);
      await this.audit.record({ actorId: actor.id, action: 'payroll.month.locked', targetType: 'payroll_run', targetId: run.number, details: { month, employees: lines.length }, ...client }, tx);
    }).catch(rethrowLocked); // a second lock or refresh that committed first: 409 month_locked, not a 500
    return this.detailOf(month);
  }

  /** Opens a locked month again. Refused once any salary in it is marked paid. The reason is kept. */
  async reopen(actor: Actor, month: string, reason: string, client: RequestInfo): Promise<PayrollMonthDetailView> {
    await this.prisma.$transaction(async (tx) => {
      const run = await this.requireRun(tx, month);
      if (isOpenStage(run.stage)) conflict('not_locked', 'This month is already open');
      if (run.journalEntryId || run.paymentEntryId) conflict('posted_to_ledger', 'The earlier payroll posted this month to the ledger, so it cannot be opened again');
      if (await tx.payrollPayment.count({ where: { line: { runId: run.id } } })) conflict('salaries_paid', 'Some salaries in this month are marked paid. Mark them unpaid first, one by one, if the month really must change');
      await tx.payrollRun.update({ where: { id: run.id }, data: { stage: 'draft', approvedBy: null, approvedAt: null, returnedNote: reason, updatedBy: actor.id } });
      await this.audit.record({ actorId: actor.id, action: 'payroll.month.reopened', targetType: 'payroll_run', targetId: run.number, reason, details: { month }, ...client }, tx);
    });
    return this.detailOf(month);
  }

  // ============================================================================================================ lines

  /** Sets the optional parts of one employee's month. Open month only. */
  async updateLine(actor: Actor, month: string, lineId: string, dto: UpdatePayrollLineRequest, client: RequestInfo): Promise<PayrollLineView> {
    await this.prisma
      .$transaction(async (tx) => {
        const run = await this.requireOpen(tx, month);
        const line = await this.requireLine(tx, run, lineId);
        const f = lineFigures({
          fixedSalary: line.baseSalary,
          advance: dto.advance ?? line.advanceDeduction,
          tax: dto.tax ?? line.tax,
          other: dto.other ?? line.otherDeductions,
        });
        if (f.net.isNegative()) conflict('negative_net', 'The deductions are more than the fixed salary. Lower them', { empId: (await tx.employee.findUnique({ where: { id: line.employeeId }, select: { empId: true } }))?.empId });
        const note = dto.note === undefined ? line.note : dto.note && dto.note.trim() ? dto.note.trim() : null;
        await tx.payrollLine.update({ where: { id: line.id }, data: { advanceDeduction: f.advance, tax: f.tax, otherDeductions: f.other, net: f.net, note } });
        const fields = (['advance', 'tax', 'other', 'note'] as const).filter((k) => dto[k] !== undefined);
        await this.audit.record({ actorId: actor.id, action: 'payroll.line.updated', targetType: 'payroll_run', targetId: run.number, details: { month, lineId, fields }, ...client }, tx);
      })
      .catch(rethrowLocked);
    return this.lineViewById(month, lineId);
  }

  /** Takes an employee out of an open month (left, or should not be paid this month). */
  async removeLine(actor: Actor, month: string, lineId: string, client: RequestInfo): Promise<{ removed: true }> {
    await this.prisma
      .$transaction(async (tx) => {
        const run = await this.requireOpen(tx, month);
        const line = await this.requireLine(tx, run, lineId);
        await tx.payrollLine.delete({ where: { id: line.id } });
        await this.audit.record({ actorId: actor.id, action: 'payroll.line.removed', targetType: 'payroll_run', targetId: run.number, details: { month, lineId }, ...client }, tx);
      })
      .catch(rethrowLocked);
    return { removed: true };
  }

  // ============================================================================================================ payment tracking

  async pay(actor: Actor, month: string, lineId: string, dto: PayPayrollRequest, client: RequestInfo): Promise<PayrollLineView> {
    this.checkPaidOn(dto.paidOn);
    await this.prisma
      .$transaction(async (tx) => {
        const run = await this.requireLocked(tx, month);
        const line = await this.requireLine(tx, run, lineId);
        if (await tx.payrollPayment.findUnique({ where: { lineId: line.id } })) conflict('already_paid', 'This salary is already marked paid');
        await tx.payrollPayment.create({ data: { lineId: line.id, paidOn: dbDate(dto.paidOn), method: dto.method, reference: dto.reference?.trim() || null, recordedBy: actor.id } });
        await this.audit.record({ actorId: actor.id, action: 'payroll.line.paid', targetType: 'payroll_run', targetId: run.number, details: { month, lineId, method: dto.method }, ...client }, tx);
      })
      .catch((e: unknown) => (isUniqueViolation(e) ? conflict('already_paid', 'This salary is already marked paid') : Promise.reject(e)));
    return this.lineViewById(month, lineId);
  }

  async unpay(actor: Actor, month: string, lineId: string, reason: string, client: RequestInfo): Promise<PayrollLineView> {
    await this.prisma.$transaction(async (tx) => {
      const run = await this.requireLocked(tx, month);
      const line = await this.requireLine(tx, run, lineId);
      const removed = await tx.payrollPayment.deleteMany({ where: { lineId: line.id } });
      if (!removed.count) conflict('not_paid', 'This salary is not marked paid');
      await this.audit.record({ actorId: actor.id, action: 'payroll.line.unpaid', targetType: 'payroll_run', targetId: run.number, reason, details: { month, lineId }, ...client }, tx);
    });
    return this.lineViewById(month, lineId);
  }

  /** Marks every salary of the month that is not paid yet. */
  async payAll(actor: Actor, month: string, dto: PayPayrollRequest, client: RequestInfo): Promise<PayrollMonthDetailView> {
    this.checkPaidOn(dto.paidOn);
    await this.prisma.$transaction(async (tx) => {
      const run = await this.requireLocked(tx, month);
      const open = await tx.payrollLine.findMany({ where: { runId: run.id, payment: { is: null } }, select: { id: true } });
      if (!open.length) conflict('nothing_to_pay', 'Every salary in this month is already marked paid');
      await tx.payrollPayment.createMany({ data: open.map((l) => ({ lineId: l.id, paidOn: dbDate(dto.paidOn), method: dto.method, reference: dto.reference?.trim() || null, recordedBy: actor.id })) });
      await this.audit.record({ actorId: actor.id, action: 'payroll.month.paid_all', targetType: 'payroll_run', targetId: run.number, details: { month, salaries: open.length, method: dto.method }, ...client }, tx);
    });
    return this.detailOf(month);
  }

  // ============================================================================================================ for documents

  /** The month as the payslip and report documents need it. Not audited here: the document service records the download. */
  async detailOf(month: string): Promise<PayrollMonthDetailView> {
    const run = await this.prisma.payrollRun.findUnique({ where: { month } });
    if (!run) {
      const missing = (await this.eligible(this.prisma, month)).length;
      return { ...(await this.monthView(null, month, [], missing)), lines: [] };
    }
    const rows = await this.prisma.payrollLine.findMany({ where: { runId: run.id }, include: LINE_INCLUDE, orderBy: { employee: { empId: 'asc' } } });
    const have = new Set(rows.map((r) => r.employeeId));
    const missing = isOpenStage(run.stage) ? (await this.eligible(this.prisma, month)).filter((e) => !have.has(e.id)).length : 0;
    const base = await this.monthView(run, month, rows, missing);
    return { ...base, lines: await this.lineViews(rows) };
  }

  /** One line of a month as the API shows it. */
  async lineViewById(month: string, lineId: string): Promise<PayrollLineView> {
    const row = await this.prisma.payrollLine.findFirst({ where: { id: lineId, run: { month } }, include: LINE_INCLUDE });
    if (!row) notFound('Payroll line');
    const people = await peopleByIds(this.prisma, [row.payment?.recordedBy]);
    return this.lineView(row, people);
  }

  /**
   * One line of a LOCKED month with the month's number, for a payslip. Pass the line id (Finance) or the employee's own id
   * (self-service). A payslip is final, so an open month has none.
   */
  async payslipData(month: string, key: { lineId: string } | { employeeId: string }): Promise<{ number: string; month: string; lockedAt: string | null; line: PayrollLineView }> {
    const run = await this.prisma.payrollRun.findUnique({ where: { month } });
    if (!run) notFound('Payroll');
    const row = await this.prisma.payrollLine.findFirst({ where: { runId: run.id, ...('lineId' in key ? { id: key.lineId } : { employeeId: key.employeeId }) }, include: LINE_INCLUDE });
    if (!row) notFound('Payroll line');
    // The employee must not learn that a month is being prepared: for them it simply does not exist yet.
    // Finance and the Director may download one before the lock; it is stamped as a draft (lockedAt is null).
    const draft = isOpenStage(run.stage);
    if (draft && 'employeeId' in key) notFound('Payslip');
    const people = await peopleByIds(this.prisma, [row.payment?.recordedBy]);
    return { number: run.number, month: run.month, lockedAt: draft ? null : iso(run.approvedAt), line: this.lineView(row, people) };
  }

  // ============================================================================================================ private

  private statusOf(run: PayrollRun, totals: Totals): PayrollMonthStatus {
    if (isOpenStage(run.stage)) return 'open';
    return totals.employees > 0 && totals.unpaidCount === 0 ? 'paid' : 'locked';
  }

  private async monthView(run: PayrollRun | null, month: string, rows: LineRow[], missingEmployees: number): Promise<PayrollMonthView> {
    const totals = rows.length ? totalsOf(rows.map((r) => ({ fixedSalary: r.baseSalary, advance: r.advanceDeduction, tax: r.tax, other: r.otherDeductions, paid: !!r.payment }))) : EMPTY_TOTALS;
    const people = run?.approvedBy ? await peopleByIds(this.prisma, [run.approvedBy]) : new Map<string, PayrollPersonRef>();
    return {
      month,
      number: run?.number ?? null,
      status: run ? this.statusOf(run, totals) : 'none',
      lockedAt: run && !isOpenStage(run.stage) ? iso(run.approvedAt) : null,
      lockedBy: run && !isOpenStage(run.stage) && run.approvedBy ? (people.get(run.approvedBy) ?? null) : null,
      reopenedNote: run?.returnedNote ?? null,
      createdAt: run ? iso(run.createdAt) : null,
      totals: totalsView(totals) satisfies PayrollTotalsView,
      missingEmployees,
    };
  }

  private async lineViews(rows: LineRow[]): Promise<PayrollLineView[]> {
    const people = await peopleByIds(this.prisma, rows.map((r) => r.payment?.recordedBy));
    return rows.map((r) => this.lineView(r, people));
  }

  /** One line, with the recorder names looked up by the caller (one query for many lines). */
  private lineView(row: LineRow, people: Map<string, PayrollPersonRef>): PayrollLineView {
    const f = lineFigures({ fixedSalary: row.baseSalary, advance: row.advanceDeduction, tax: row.tax, other: row.otherDeductions });
    const payment: PayrollPaymentView | null = row.payment
      ? {
          paidOn: dayOf(row.payment.paidOn),
          method: row.payment.method as PayrollPayMethod,
          reference: row.payment.reference,
          recordedBy: people.get(row.payment.recordedBy) ?? { empId: '', name: '' },
          recordedAt: row.payment.createdAt.toISOString(),
        }
      : null;
    return {
      id: row.id,
      empId: row.employee.empId,
      name: row.employee.fullName,
      designation: row.employee.designation,
      department: row.employee.department.name,
      fixedSalary: money(f.fixedSalary),
      advance: money(f.advance),
      tax: money(f.tax),
      other: money(f.other),
      deductions: money(f.deductions),
      net: money(f.net),
      note: row.note,
      regularMinutes: row.regularMinutes,
      additionalMinutes: row.additionalMinutes,
      autoCheckouts: row.autoCheckouts,
      payment,
    };
  }

  /**
   * The month's attendance hours per employee (database id), INFORMATION ONLY: they never change an amount. Read BEFORE the
   * payroll transaction (a month of attendance is a heavy read; it must not hold the transaction open). A session that is still
   * running counts 0 until it is closed; on a locked month the line keeps the figures as at the lock.
   */
  private async hoursOf(month: string, employeeIds: string[]): Promise<Map<string, LineHours>> {
    const summaries = await this.attendance.monthSummary(month, employeeIds);
    return new Map(summaries.map((s) => [s.employeeId, { regularMinutes: s.regularMinutes, additionalMinutes: s.additionalMinutes, autoCheckouts: s.autoCheckouts }]));
  }

  /** The employees whose hours a refresh (lines + eligible people) or a lock (lines only) needs. */
  private async employeeIdsFor(month: string, withEligible: boolean): Promise<string[]> {
    const run = await this.prisma.payrollRun.findUnique({ where: { month }, select: { lines: { select: { employeeId: true } } } });
    const ids = new Set((run?.lines ?? []).map((l) => l.employeeId));
    if (withEligible) for (const e of await this.eligible(this.prisma, month)) ids.add(e.id);
    return [...ids];
  }

  /**
   * Copies the hours onto existing lines (open month only), skipping lines whose figures did not change. A line whose person
   * was not read (added after the read, or not employed by attendance's rules) keeps what it has.
   */
  private async writeHours(tx: Prisma.TransactionClient, lines: { id: string; employeeId: string; regularMinutes?: number | null; additionalMinutes?: number | null; autoCheckouts?: number | null }[], hours: Map<string, LineHours>): Promise<void> {
    for (const line of lines) {
      const h = hours.get(line.employeeId);
      if (!h) continue;
      if (line.regularMinutes === h.regularMinutes && line.additionalMinutes === h.additionalMinutes && line.autoCheckouts === h.autoCheckouts) continue;
      await tx.payrollLine.update({ where: { id: line.id }, data: h });
    }
  }

  /** Employees who belong in the month: employed at some point in it and with a fixed salary above zero. */
  private eligible(db: Db, month: string) {
    return db.employee.findMany({
      where: { ...employedInMonthWhere(month), pay: { is: { baseSalary: { gt: 0 } } } },
      select: { id: true, empId: true, pay: { select: { baseSalary: true } } },
      orderBy: { empId: 'asc' },
    });
  }

  private async requireRun(tx: Prisma.TransactionClient, month: string): Promise<PayrollRun> {
    const run = await tx.payrollRun.findUnique({ where: { month } });
    if (!run) notFound(`Payroll for ${month}`);
    return run;
  }

  private async requireOpen(tx: Prisma.TransactionClient, month: string): Promise<PayrollRun> {
    const run = await this.requireRun(tx, month);
    if (!isOpenStage(run.stage)) conflict('month_locked', 'This month is locked. Open it again to change it');
    return run;
  }

  private async requireLocked(tx: Prisma.TransactionClient, month: string): Promise<PayrollRun> {
    const run = await this.requireRun(tx, month);
    if (isOpenStage(run.stage)) conflict('not_locked', 'Lock the month before marking salaries paid');
    return run;
  }

  private async requireLine(tx: Prisma.TransactionClient, run: PayrollRun, lineId: string): Promise<PayrollLine> {
    const line = await tx.payrollLine.findFirst({ where: { id: lineId, runId: run.id } });
    if (!line) notFound('Payroll line');
    return line;
  }

  private checkPaidOn(day: string): void {
    if (day > pkDate(this.clock.now())) badRequest('future_date', 'A salary cannot be marked paid on a day that has not come yet');
  }
}

/** Attendance hours copied onto a payroll line, for information only. */
interface LineHours {
  regularMinutes: number;
  additionalMinutes: number;
  autoCheckouts: number;
}

/** An employee attendance has no figures for (not employed on any day of the month): zero hours. */
const NO_HOURS: LineHours = { regularMinutes: 0, additionalMinutes: 0, autoCheckouts: 0 };

function newLine(runId: string, employeeId: string, fixed: Prisma.Decimal, hours: LineHours = NO_HOURS): Prisma.PayrollLineCreateManyInput {
  const f = lineFigures({ fixedSalary: fixed, advance: 0, tax: 0, other: 0 });
  return {
    ...hours,
    runId,
    employeeId,
    baseSalary: f.fixedSalary,
    allowances: 0,
    bonus: 0,
    unpaidDays: 0,
    unpaidDeduction: 0,
    taxableIncome: 0,
    tax: 0,
    advanceDeduction: 0,
    otherDeductions: 0,
    net: f.net,
    workingDays: 0,
  };
}

/** The database refuses a change to a locked month's lines; say so in the usual shape. */
function rethrowLocked(error: unknown): never {
  if (error instanceof Error && /payroll lines cannot change/.test(error.message)) conflict('month_locked', 'This month was locked a moment ago. Open it again to change it');
  throw error;
}
