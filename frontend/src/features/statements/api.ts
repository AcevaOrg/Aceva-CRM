/**
 * Module 10 service functions. Statements are computed from posted ledger entries (plan §14).
 * Mock mode computes all 11 types in the browser; live mode (NEXT_PUBLIC_LIVE_MODULES contains m10, together with m1, m2 and m9)
 * uses live-api.ts against the real endpoints named in each JSDoc (spec §7.3). Amounts are PKR unless USD is asked for.
 */
import { monthKeyOf } from "@/features/ledger/logic";
import { accountsTable, billsTable, bookLines, partiesTable, periodsTable, projectsList, ratesTable, receivablesTable } from "@/features/ledger/store";
import { isLive } from "@/lib/api/http";
import { ApiError, mock, notFound } from "@/lib/api/mock";
import { getViewer } from "@/lib/auth/viewer";
import { table } from "@/mocks/db";
import { liveStatementsApi } from "./live-api";
import {
  apDue, arAging, balanceSheet, cashFlow, comprehensiveIncome, dayEnd, dayStart, equityStatement, generalLedger, incomeChecks,
  incomeStatement, mergeCompare, profitByProject, taxPayable, trialBalance, ymd, type BuildContext, type Built,
} from "./logic";
import { STATEMENT_META, STATEMENT_ORDER, type Statement, type StatementCopy, type StatementParams, type StatementsApi } from "./types";

const finals = () => table<{ key: string; by: string; at: string }>("statements.final", () => []);
const copies = () => table<StatementCopy>("statements.copies", () => []);

/** The demo's rule, the same as the server's: the Director and the finance person change copies, others only read. */
function editor() {
  const v = getViewer();
  if (!v.can("finance.entry_create") && !v.can("finance.close_approve")) throw new ApiError("forbidden", "Only the Director or the finance person can change edited copies.", 403);
  return v.employee.empId;
}
const findCopy = (id: string) => {
  const copy = copies().find((c) => c.id === id);
  if (!copy) throw notFound("Copy");
  return copy;
};
const keyOf = (p: StatementParams) => `${p.type}|${p.from}|${p.to}`;

export function rateAt(time: number) {
  const rates = ratesTable();
  const m = monthKeyOf(new Date(time));
  return Number((rates.find((r) => r.month === m) ?? rates[rates.length - 1])?.rate ?? 283);
}

export function buildContext(divisor = 1): BuildContext {
  return {
    lines: bookLines(),
    accounts: accountsTable(),
    receivables: receivablesTable(),
    bills: billsTable(),
    parties: partiesTable(),
    projects: projectsList(),
    rateAt,
    divisor,
  };
}

function build(ctx: BuildContext, p: StatementParams, from: number, to: number): Built {
  switch (p.type) {
    case "balance-sheet":
      return balanceSheet(ctx, to);
    case "income": {
      const is = incomeStatement(ctx, from, to);
      return { sections: is.sections, checks: incomeChecks(ctx, to, balanceSheet(ctx, to)) };
    }
    case "cash-flow":
      return cashFlow(ctx, from, to, balanceSheet(ctx, to));
    case "equity":
      return equityStatement(ctx, from, to, balanceSheet(ctx, to));
    case "comprehensive":
      return comprehensiveIncome(ctx, from, to);
    case "trial-balance":
      return trialBalance(ctx, to);
    case "general-ledger":
      return generalLedger(ctx, p.accountId ?? "acc-1110", from, to);
    case "ar-aging":
      return arAging(ctx, to);
    case "ap-due":
      return apDue(ctx, to);
    case "profit-by-project":
      return profitByProject(ctx, from, to);
    case "tax-payable":
      return taxPayable(ctx, from, to);
  }
}

function statusOf(p: StatementParams, from: number, to: number): Pick<Statement, "status" | "snapshotAt" | "finalBy"> {
  if (!STATEMENT_META[p.type].isStatement) return { status: "draft" };
  const months: string[] = [];
  for (let d = new Date(from); d.getTime() <= to; d.setMonth(d.getMonth() + 1, 1)) months.push(monthKeyOf(d));
  const periods = periodsTable();
  const allClosed = months.length > 0 && months.every((m) => periods.find((x) => x.month === m)?.status === "closed");
  const end = new Date(to);
  const monthEnd = new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate() === end.getDate();
  if (allClosed && monthEnd) {
    const last = periods.find((x) => x.month === months[months.length - 1]);
    return { status: "snapshot", snapshotAt: last?.approvedAt };
  }
  const f = finals().find((x) => x.key === keyOf(p));
  return f ? { status: "final", finalBy: f.by } : { status: "draft" };
}

export const mockStatementsApi: StatementsApi = {
  /** GET /statements/:type?from&to&currency&compare&version (and /reports/:type?...&accountId&by) */
  get: (p: StatementParams) =>
    mock<Statement>(() => {
      if (!getViewer().can("statements.view")) notFound("Statement");
      const from = dayStart(p.from);
      const to = dayEnd(p.to);
      const divisor = p.currency === "USD" ? rateAt(to) : 1;
      const ctx = buildContext(divisor);
      const cur = build(ctx, p, from, to);
      let sections = cur.sections;
      let compare: Statement["compare"];
      if (p.compare && cur.sections.length) {
        const len = to - from;
        const prevTo = from - 1;
        const prevFrom = prevTo - len;
        sections = mergeCompare(cur.sections, build(ctx, p, prevFrom, prevTo).sections);
        compare = { from: ymd(prevFrom), to: ymd(prevTo) };
      }
      const meta = STATEMENT_META[p.type];
      return {
        type: p.type,
        title: meta.title,
        description: meta.description,
        from: p.from,
        to: p.to,
        currency: p.currency,
        rate: divisor.toFixed(2),
        rateDate: null,
        compare,
        sections,
        table: cur.table,
        checks: cur.checks,
        warnings: [],
        generatedAt: new Date().toISOString(),
        accountId: p.type === "general-ledger" ? (p.accountId ?? "acc-1110") : undefined,
        ...statusOf(p, from, to),
      };
    }, { delay: 250 }),

  /** POST /statements/:type/mark-final (the Director only, `finance.close_approve`, when every check passes) */
  markFinal: (p: StatementParams) =>
    mock(() => {
      const v = getViewer();
      if (!v.can("statements.view") || !v.can("finance.close_approve")) throw new ApiError("forbidden", "Only the Director marks statements final.", 403);
      const from = dayStart(p.from);
      const to = dayEnd(p.to);
      const built = build(buildContext(), p, from, to);
      if (built.checks.some((c) => !c.pass)) throw new ApiError("validation", "A built-in check failed, so this statement can't be marked final.");
      const list = finals();
      if (!list.some((x) => x.key === keyOf(p))) list.push({ key: keyOf(p), by: v.employee.empId, at: new Date().toISOString() });
    }),

  /** GET /accounts (for the general-ledger account picker) */
  accounts: () => mock(() => accountsTable().filter((a) => !a.isHeader), { delay: 60 }),

  /** GET /statements/:type/export and GET /reports/:type/export: the SERVER builds the file, so the demo has none (nothing is faked). */
  exportFile: (p: StatementParams) =>
    mock((): never => {
      throw new ApiError("not_available", `${STATEMENT_META[p.type].title} files are built by the server. Switch the statements module live (m10) to export.`, 400);
    }),

  copies: (type) => mock(() => copies().filter((c) => c.type === type).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))),
  copy: (id) => mock(() => structuredClone(findCopy(id))),
  createCopy: (input) =>
    mock(() => {
      const by = editor();
      const now = new Date().toISOString();
      const copy: StatementCopy = { ...input, id: crypto.randomUUID(), autoTotals: input.autoTotals ?? true, version: 1, createdByEmpId: by, createdAt: now, updatedByEmpId: by, updatedAt: now };
      copies().push(copy);
      return structuredClone(copy);
    }),
  updateCopy: (id, change) =>
    mock(() => {
      const by = editor();
      const copy = findCopy(id);
      if (copy.version !== change.version) throw new ApiError("conflict", "Someone else saved this copy while you were editing it.", 409);
      Object.assign(copy, { title: change.title, content: change.content, autoTotals: change.autoTotals, version: copy.version + 1, updatedByEmpId: by, updatedAt: new Date().toISOString() });
      return structuredClone(copy);
    }),
  deleteCopy: (id) =>
    mock(() => {
      editor();
      copies().splice(copies().indexOf(findCopy(id)), 1);
    }),
  exportCopy: () =>
    mock((): never => {
      throw new ApiError("not_available", "Files are built by the server. Switch the statements module live (m10) to export.", 400);
    }),

  /** GET /statements/snapshots/:month (the demo has one version per closed month) */
  snapshots: (month: string) =>
    mock(() => {
      const period = periodsTable().find((x) => x.month === month);
      if (!period || period.status !== "closed") return { month, versions: [] };
      return {
        month,
        versions: [{ version: 1, createdAt: period.approvedAt ?? new Date().toISOString(), byEmpId: period.approvedBy ?? null, source: "close" as const, current: true, supersededAt: null, verified: true, types: STATEMENT_ORDER }],
      };
    }),

  /** GET /settings/finance (`financeYearStartMonth`); the demo keeps July */
  financeYearStartMonth: () => mock(() => 7, { delay: 0 }),
};

/** Live mode (`m10`) talks to the real API; otherwise the demo data above. */
export const statementsApi: StatementsApi = isLive("m10") ? liveStatementsApi : mockStatementsApi;
