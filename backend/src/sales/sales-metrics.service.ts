import { Injectable } from '@nestjs/common';
import {
  type Currency,
  SALES_DAILY_METRICS,
  type SalesCurrencyTotals,
  type SalesDailyMetric,
  type SalesDailyTargetsView,
  type SalesMetricResult,
  type SalesMonthlyTargetsView,
} from '@aceva/contracts';
import { companyDay, companyDayRange, companyMonthRange, dbDate } from '../common/pakistan-time';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SALES_MANAGE, SALES_OWN } from './sales-access.service';
import type { Db } from './sales-errors';
import { person } from './sales-views';

type DailyTargetRow = Prisma.SalesDailyTargetGetPayload<{ include: { setBy: { select: { empId: true; fullName: true } } } }>;
type MonthlyTargetRow = Prisma.SalesMonthlyTargetGetPayload<{ include: { setBy: { select: { empId: true; fullName: true } } } }>;

/** The role of the sales staff (plan section 20: sales executives). */
/**
 * The Sales department, by its existing code (departments.code is fixed when a department is created and never edited; the
 * screens already read "dep-sales" as the Sales department).
 */
export const SALES_DEPARTMENT = 'dep-sales';

/**
 * The salespeople of the daily sales report and the report dashboard: members of the Sales department, below the Owner
 * and the Director (levels 1 and 2 oversee and manage sales; they are not salespeople). A sales manager outside the
 * Sales department (the Director) counts as sales staff for targets and commission, but is not in the report.
 * SALES_OVERSIGHT_MAX_LEVEL: levels 1 and 2, the Owner and the Director.
 */
export const SALES_OVERSIGHT_MAX_LEVEL = 2;
export const SALES_REPORT_STAFF: Prisma.EmployeeWhereInput = { department: { code: SALES_DEPARTMENT, archivedAt: null }, level: { number: { gt: SALES_OVERSIGHT_MAX_LEVEL } } };
/**
 * Reading reports already built: only the Owner and the Director are hidden. A report is frozen, so someone who later
 * leaves the Sales department keeps their past reports on screen.
 */
export const SALES_REPORT_READERS_SHOWN: Prisma.EmployeeWhereInput = { level: { number: { gt: SALES_OVERSIGHT_MAX_LEVEL } } };

/** [start, end) of a Pakistan day, as instants. */
/** A sales day is a company day: 2:00 AM to 2:00 AM Pakistan time (days before COMPANY_DAY_FROM: midnight to midnight). */
export const dayRange = (day: string) => {
  const { start, end } = companyDayRange(day);
  return { gte: start, lt: end };
};
/** [start, end) of a month (Pakistan time), as instants. */
/** A sales month is a company month: from 2:00 AM on the 1st (work done at 1 AM on the 1st counts for the month ending). */
export const monthRange = (month: string) => {
  const { start, end } = companyMonthRange(month);
  return { gte: start, lt: end };
};

/**
 * Module 15.6: what is measured, against which targets (plan section 20; approved decisions 10-12 and the M15.6 answers).
 *  - leads added: leads the person added or imported (created_by) that Pakistan day;
 *  - follow-ups done: "follow-up done" activities the person recorded that day;
 *  - emails sent: what the connected tools counted for the person (Module 16), plus "email sent" activities logged by
 *    hand for a lead that no tool counted that day (so nothing is counted twice);
 *  - emails checked: the person's MillionVerifier checks (Module 16). Before MillionVerifier is connected: NOT MEASURED
 *    (null, never 0);
 *  - monthly: meetings booked (meeting activities with a date), proposals sent (proposal activities with a link), and the
 *    value of the person's deals confirmed Won that month, per currency (never converted).
 * A day is met only when every target that is set and measured is met; with none, the result is null ("no targets").
 * Who is measured: the sales staff (salespeople() below), the same rule for targets, logs, reports and the dashboard.
 */
@Injectable()
export class SalesMetricsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The sales staff (approved M15.6 rule): ACTIVE employees who either
   *  - belong to the Sales department (dep-sales, not archived) AND hold the sales-work permission sales.own, or
   *  - hold the sales-management permission sales.targets (the Director's role, or the sales_manager duty).
   * Being Level 4 or having the default "sales" role is not enough on its own: an HR, Finance or Engineering employee who
   * holds sales.own outside the Sales department is not sales staff. Permissions come from the role and active duties,
   * exactly as everywhere else. Reports already built are never touched by this rule (they are frozen rows).
   */
  async salespeople(
    db: Db = this.prisma,
    among?: Prisma.EmployeeWhereInput,
    /** M15.7 commission eligibility also counts people on notice (still employed); everything else uses active only. */
    statuses: readonly string[] = ['active'],
  ): Promise<Array<{ id: string; empId: string; fullName: string }>> {
    const eligible = await db.$queryRaw<Array<{ id: string }>>`
      SELECT e.id FROM employees e
      JOIN departments d ON d.id = e.department_id
      WHERE e.status::text = ANY(${[...statuses]}::text[]) AND (
        (d.code = ${SALES_DEPARTMENT} AND d.archived_at IS NULL AND (
          EXISTS (SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = e.role_id AND p.key = ${SALES_OWN})
          OR EXISTS (SELECT 1 FROM employee_duties ed JOIN duty_permissions dp ON dp.duty_id = ed.duty_id JOIN permissions p ON p.id = dp.permission_id
                     WHERE ed.employee_id = e.id AND ed.ended_at IS NULL AND p.key = ${SALES_OWN})))
        OR EXISTS (SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = e.role_id AND p.key = ${SALES_MANAGE})
        OR EXISTS (SELECT 1 FROM employee_duties ed JOIN duty_permissions dp ON dp.duty_id = ed.duty_id JOIN permissions p ON p.id = dp.permission_id
                   WHERE ed.employee_id = e.id AND ed.ended_at IS NULL AND p.key = ${SALES_MANAGE}))`;
    if (!eligible.length) return [];
    return db.employee.findMany({
      where: { AND: [{ id: { in: eligible.map((r) => r.id) } }, ...(among ? [among] : [])] },
      select: { id: true, empId: true, fullName: true },
      orderBy: { empId: 'asc' },
    });
  }

  /** The salespeople of the daily report and its dashboard (SALES_REPORT_STAFF): sales staff without the Owner and the Director. */
  async reportStaff(db: Db = this.prisma, among?: Prisma.EmployeeWhereInput): Promise<Array<{ id: string; empId: string; fullName: string }>> {
    return this.salespeople(db, among ? { AND: [among, SALES_REPORT_STAFF] } : SALES_REPORT_STAFF);
  }

  async isSalesperson(employeeId: string, db: Db = this.prisma): Promise<boolean> {
    return (await this.salespeople(db, { id: employeeId })).length > 0;
  }

  /** The daily targets in force on a day: the latest row of the latest effective day on or before it. */
  dailyTargetsOn(employeeId: string, day: string, db: Db = this.prisma): Promise<DailyTargetRow | null> {
    return db.salesDailyTarget.findFirst({
      where: { employeeId, effectiveFrom: { lte: dbDate(day) } },
      include: { setBy: { select: { empId: true, fullName: true } } },
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    });
  }

  /** A change already set for a day after `day`, if any (the latest one). */
  dailyTargetsAfter(employeeId: string, day: string, db: Db = this.prisma): Promise<DailyTargetRow | null> {
    return db.salesDailyTarget.findFirst({
      where: { employeeId, effectiveFrom: { gt: dbDate(day) } },
      include: { setBy: { select: { empId: true, fullName: true } } },
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    });
  }

  monthlyTargets(employeeId: string, month: string, db: Db = this.prisma): Promise<MonthlyTargetRow | null> {
    return db.salesMonthlyTarget.findFirst({ where: { employeeId, month }, include: { setBy: { select: { empId: true, fullName: true } } }, orderBy: { createdAt: 'desc' } });
  }

  dailyTargetsView(r: DailyTargetRow | null): SalesDailyTargetsView | null {
    if (!r) return null;
    return {
      effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10),
      leadsAdded: r.leadsAdded,
      emailsChecked: r.emailsChecked,
      emailsSent: r.emailsSent,
      followUpsDone: r.followUpsDone,
      setBy: person(r.setBy),
      setAt: r.createdAt.toISOString(),
    };
  }

  monthlyTargetsView(r: MonthlyTargetRow | null): SalesMonthlyTargetsView | null {
    if (!r) return null;
    return {
      month: r.month,
      meetingsBooked: r.meetingsBooked,
      proposalsSent: r.proposalsSent,
      wonValue: r.wonAmount && r.wonCurrency ? { amount: r.wonAmount.toFixed(2), currency: r.wonCurrency } : null,
      setBy: person(r.setBy),
      setAt: r.createdAt.toISOString(),
    };
  }

  /** The measured values of one Pakistan day (a value is null only while the tool that measures it is not connected). */
  async dailyValues(employeeId: string, day: string, db: Db = this.prisma): Promise<Record<SalesDailyMetric, number | null>> {
    const range = dayRange(day);
    const [leadsAdded, followUpsDone, emailsSent, emailsChecked] = await Promise.all([
      db.salesLead.count({ where: { createdBy: employeeId, createdAt: range } }),
      db.salesActivity.count({ where: { actorId: employeeId, kind: 'follow_up', occurredAt: range } }),
      this.countContacts(employeeId, 'email_sent', range, db),
      this.emailsChecked(employeeId, day, db),
    ]);
    return { leadsAdded, emailsChecked, emailsSent, followUpsDone };
  }

  /**
   * Contacts of one kind in a time range, never counted twice: every item a tool counted for the person (not a
   * duplicate, not excluded after a flag; from a mailbox only mail with a lead of the CRM, whoever owns it), plus the entries they logged
   * by hand, except one for a lead a tool already counted that Pakistan day.
   */
  async countContacts(employeeId: string, kind: 'email_sent' | 'reply' | 'call', range: { gte: Date; lt: Date }, db: Db = this.prisma): Promise<number> {
    const rows = await db.$queryRaw<Array<{ n: number }>>`
      SELECT (
        (SELECT count(*) FROM integration_items i
          WHERE i.employee_id = ${employeeId}::uuid AND i.kind = ${kind} AND i.duplicate_of_id IS NULL AND i.excluded_at IS NULL
            AND i.occurred_at >= ${range.gte} AND i.occurred_at < ${range.lt}
            -- Anyone with a mailbox can send mail to any address: from a mailbox, only mail with a lead counts
            -- (or mail that an Apollo account reported too: 'apollo' or 'apollo-<label>').
            -- A colleague's lead counts too (i.lead_id is empty then: nothing is written on a lead the sender does not own).
            AND (i.tool <> 'mailboxes' OR i.lead_id IS NOT NULL
                 OR EXISTS (SELECT 1 FROM sales_leads l WHERE l.email_normalized = i.contact_email AND l.archived_at IS NULL)
                 OR EXISTS (SELECT 1 FROM integration_items d WHERE d.duplicate_of_id = i.id AND (d.tool = 'apollo' OR d.tool LIKE 'apollo-%'))))
        +
        (SELECT count(*) FROM sales_activities a
          WHERE a.actor_id = ${employeeId}::uuid AND a.kind::text = ${kind} AND a.source = 'manual'
            AND a.occurred_at >= ${range.gte} AND a.occurred_at < ${range.lt}
            -- same company day (2:00 AM to 2:00 AM). This ignores COMPANY_DAY_FROM, so before that day a manual item from
            -- 00:00-02:00 also matches the previous evening's integration item; it only affects recomputing old days.
            AND NOT EXISTS (
              SELECT 1 FROM integration_items t
               WHERE t.employee_id = a.actor_id AND t.lead_id = a.lead_id AND t.kind = ${kind} AND t.duplicate_of_id IS NULL AND t.excluded_at IS NULL
                 AND ((t.occurred_at AT TIME ZONE 'Asia/Karachi') - interval '2 hours')::date = ((a.occurred_at AT TIME ZONE 'Asia/Karachi') - interval '2 hours')::date))
      )::int AS n`;
    return rows[0]?.n ?? 0;
  }

  /** The person's email checks of a day, or null when MillionVerifier was not connected yet on that day. */
  private async emailsChecked(employeeId: string, day: string, db: Db): Promise<number | null> {
    const tool = await db.integrationConnection.findUnique({ where: { tool: 'millionverifier' }, select: { connectedAt: true } });
    if (!tool?.connectedAt || companyDay(tool.connectedAt) > day) return null;
    return db.integrationItem.count({ where: { employeeId, kind: 'email_check', excludedAt: null, occurredAt: dayRange(day) } });
  }

  /** Each metric against its target, and the day's result (null: no measurable target set). */
  evaluate(values: Record<SalesDailyMetric, number | null>, targets: Pick<SalesDailyTargetsView, SalesDailyMetric> | null): { metrics: Record<SalesDailyMetric, SalesMetricResult>; met: boolean | null; unmeasured: SalesDailyMetric[] } {
    const metrics = {} as Record<SalesDailyMetric, SalesMetricResult>;
    for (const k of SALES_DAILY_METRICS) {
      const value = values[k];
      const measured = value !== null;
      const target = targets?.[k] ?? null;
      metrics[k] = { value, measured, target, met: value !== null && target !== null ? value >= target : null };
    }
    const judged = SALES_DAILY_METRICS.map((k) => metrics[k].met).filter((m): m is boolean => m !== null);
    return { metrics, met: judged.length ? judged.every(Boolean) : null, unmeasured: SALES_DAILY_METRICS.filter((k) => !metrics[k].measured) };
  }

  /** The monthly figures: meetings booked, proposals sent, and the Won value per currency. */
  async monthValues(employeeId: string, month: string, db: Db = this.prisma): Promise<{ meetingsBooked: number; proposalsSent: number; won: SalesCurrencyTotals }> {
    const range = monthRange(month);
    const [meetingsBooked, proposalsSent, won] = await Promise.all([
      db.salesActivity.count({ where: { actorId: employeeId, kind: 'meeting', meetingAt: { not: null }, occurredAt: range } }),
      db.salesActivity.count({ where: { actorId: employeeId, kind: 'proposal', proposalUrl: { not: null }, occurredAt: range } }),
      db.salesDeal.groupBy({ by: ['currency'], where: { ownerId: employeeId, wonStatus: 'confirmed', wonConfirmedAt: range }, _sum: { value: true }, _count: { _all: true } }),
    ]);
    return { meetingsBooked, proposalsSent, won: currencyTotals(won) };
  }
}

/** Prisma groupBy rows (by currency) as totals per currency, never converted. */
export function currencyTotals(rows: Array<{ currency: Currency; _sum: { value: Prisma.Decimal | null }; _count: { _all: number } }>): SalesCurrencyTotals {
  return rows
    .map((r) => ({ currency: r.currency, total: r._sum.value ? r._sum.value.toFixed(2) : '0.00', count: r._count._all }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}
