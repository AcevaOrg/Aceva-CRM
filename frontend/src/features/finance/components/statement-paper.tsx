/** A prepared statement as a page: what is read on screen once it is final, and what is printed. */
import { computeFinanceStatement, FINANCE_STATEMENT_SECTIONS, type FinanceStatementTotals, type FinanceStatementType } from "@aceva/contracts";
import { AcevaLetterhead } from "@/components/layout/logo";
import { Money } from "@/components/shared/money";
import { formatDate } from "@/lib/dates";
import { toNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface PaperLine {
  key: string;
  section: string;
  title: string;
  amount: string;
  note?: string | null;
}

export const GROUP_LABEL: Record<string, string> = {
  inflows: "Cash inflows",
  outflows: "Cash outflows",
  revenue: "Revenue",
  expenses: "Expenses",
  opening: "Opening equity",
  additions: "Additions",
  profit: "Net profit or loss",
  withdrawals: "Withdrawals and distributions",
  assets: "Assets",
  liabilities: "Liabilities",
  equity: "Equity",
};

/** The groups of a statement type, in the order they are shown, each with its sections. */
export function statementGroups(type: FinanceStatementType) {
  const sections = FINANCE_STATEMENT_SECTIONS[type];
  return [...new Set(sections.map((s) => s.group))].map((key) => ({ key, label: GROUP_LABEL[key] ?? key, sections: sections.filter((s) => s.group === key) }));
}

/** The statement's own figures, in reading order. */
export function statementResults(type: FinanceStatementType, totals: FinanceStatementTotals): { label: string; value: string }[] {
  const r = totals.results;
  if (type === "cash-flow") return [{ label: "Total cash inflows", value: totals.groups.inflows }, { label: "Total cash outflows", value: totals.groups.outflows }, { label: "Net cash flow", value: r.netCashFlow }];
  if (type === "income") return [{ label: "Total revenue", value: totals.groups.revenue }, { label: "Total expenses", value: totals.groups.expenses }, { label: toNumber(r.netProfit) < 0 ? "Net loss" : "Net profit", value: r.netProfit }];
  if (type === "equity") return [{ label: "Opening equity", value: totals.groups.opening }, { label: "Closing equity", value: r.closingEquity }];
  return [
    { label: "Total assets", value: totals.groups.assets },
    { label: "Total liabilities", value: totals.groups.liabilities },
    { label: "Total equity", value: totals.groups.equity },
    { label: "Total liabilities and equity", value: r.liabilitiesAndEquity },
  ];
}

export const periodText = (type: FinanceStatementType, from: string, to: string) => (type === "balance-sheet" ? `As at ${formatDate(to)}` : `For ${formatDate(from)} to ${formatDate(to)}`);

export function FinanceStatementPaper({
  type,
  title,
  from,
  to,
  status,
  notes,
  lines,
  className,
}: {
  type: FinanceStatementType;
  title: string;
  from: string;
  to: string;
  status: "draft" | "final";
  notes?: string | null;
  lines: PaperLine[];
  className?: string;
}) {
  const totals = computeFinanceStatement(type, lines);
  return (
    <article className={cn("mx-auto w-full max-w-3xl rounded-xl border border-border bg-card px-5 py-7 shadow-strata sm:px-10 print:max-w-none print:border-0 print:p-0 print:shadow-none", className)}>
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <AcevaLetterhead />
        <div className="text-right">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">ACEVA Technology (Private) Limited</p>
          <h2 className="text-[20px] font-semibold">{title}</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {periodText(type, from, to)} · PKR{status === "draft" ? " · DRAFT, not final" : ""}
          </p>
        </div>
      </header>
      {statementGroups(type).map((g) => {
        const rows = lines.filter((l) => g.sections.some((s) => s.key === l.section));
        if (!rows.length) return null;
        return (
          <section key={g.key} className="mt-5">
            <h3 className="text-[13px] font-semibold uppercase tracking-wider">{g.label}</h3>
            {g.sections.map((s) => {
              const inSection = lines.filter((l) => l.section === s.key);
              if (!inSection.length) return null;
              return (
                <div key={s.key} className="mt-2">
                  {g.sections.length > 1 && <p className="text-[12.5px] font-medium text-muted-foreground">{s.label}</p>}
                  <table className="w-full text-[13px]">
                    <tbody>
                      {inSection.map((l) => (
                        <tr key={l.key} className="border-b border-border/60">
                          <td className="py-1.5 pl-3">
                            {l.title}
                            {l.note && <span className="block text-[11.5px] text-muted-foreground">{l.note}</span>}
                          </td>
                          <td className="w-40 py-1.5 text-right">
                            <Money value={toNumber(l.amount)} exact />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })}
            <p className="flex justify-between border-b-2 border-foreground/30 py-1.5 text-[13px] font-semibold">
              <span>Total {g.label.toLowerCase()}</span>
              <Money value={toNumber(totals.groups[g.key])} exact />
            </p>
          </section>
        );
      })}
      <dl className="mt-6 grid gap-1 border-t border-border pt-3">
        {statementResults(type, totals).map((r, i, all) => (
          <div key={r.label} className={cn("flex justify-between text-[13.5px]", i === all.length - 1 && "border-b-4 border-double border-foreground/40 py-1 font-semibold")}>
            <dt>{r.label}</dt>
            <dd>
              <Money value={toNumber(r.value)} exact />
            </dd>
          </div>
        ))}
        {totals.balanced === false && (
          <p className="text-[13px] font-semibold text-danger">
            Does not balance. Difference: <Money value={toNumber(totals.results.difference)} exact />
          </p>
        )}
      </dl>
      {notes && <p className="mt-5 whitespace-pre-wrap text-[12.5px] text-muted-foreground">{notes}</p>}
    </article>
  );
}
