/** Rules behind the live Settings forms (task sizes, tax slabs, finance year). No React, so they are unit tested. */
import { createTaxSlabSetSchema, type SizeRuleView, type TaxSlabView } from "@aceva/contracts";

/* ---------------- Task sizes ---------------- */

const NUMBERS = ["hours", "points", "days"] as const;
export type SizeUpdate = { size: SizeRuleView["size"]; patch: Partial<Omit<SizeRuleView, "size">> };

/** A bigger size never gets less than a smaller one (XS to L; XL must be split, so it is not compared). */
function orderProblem(rules: SizeRuleView[]): string | null {
  const scored = rules.filter((r) => r.size !== "XL");
  for (let i = 1; i < scored.length; i++) {
    const [smaller, bigger] = [scored[i - 1], scored[i]];
    if (bigger.hours < smaller.hours) return `${bigger.size} cannot have fewer hours than ${smaller.size}.`;
    if (bigger.points < smaller.points) return `${bigger.size} cannot be worth fewer points than ${smaller.size}.`;
    if ((bigger.days ?? 0) < (smaller.days ?? 0)) return `${bigger.size} cannot have fewer working days than ${smaller.size}.`;
  }
  return null;
}

/** The first thing wrong with the table (rows in the order XS to XL), or null when the server will take it. */
export function sizeTableProblem(rules: SizeRuleView[]): string | null {
  for (const r of rules) {
    const meaning = r.meaning.trim().length;
    const label = r.hoursLabel.trim().length;
    if (meaning < 2 || meaning > 120) return `${r.size}: the meaning needs 2 to 120 characters.`;
    if (label < 1 || label > 60) return `${r.size}: write how the time is shown, for example "2 to 4 h".`;
    if (!(r.hours >= 0.5 && r.hours <= 500)) return `${r.size}: hours go from 0.5 to 500.`;
    if (!Number.isInteger(r.points) || r.points < 0 || r.points > 100) return `${r.size}: points are a whole number from 0 to 100.`;
    if (r.days !== null && (!Number.isInteger(r.days) || r.days < 0 || r.days > 60)) return `${r.size}: working days are a whole number from 0 to 60.`;
  }
  return orderProblem(rules);
}

function changedFields(before: SizeRuleView, after: SizeRuleView): SizeUpdate["patch"] {
  const patch: SizeUpdate["patch"] = {};
  if (after.meaning.trim() !== before.meaning) patch.meaning = after.meaning.trim();
  if (after.hoursLabel.trim() !== before.hoursLabel) patch.hoursLabel = after.hoursLabel.trim();
  if (after.hours !== before.hours) patch.hours = after.hours;
  if (after.points !== before.points) patch.points = after.points;
  if (after.days !== null && after.days !== before.days) patch.days = after.days;
  return patch;
}

/**
 * The requests that take the saved table to the new one. The server saves one size at a time and checks the whole table
 * after each, so the order matters: raising M above today's L only works once L has been raised.
 */
export function planSizeUpdates(saved: SizeRuleView[], next: SizeRuleView[]): SizeUpdate[] {
  const table = saved.map((r) => ({ ...r }));
  const at = (size: SizeRuleView["size"]) => table.findIndex((r) => r.size === size);
  const steps: SizeUpdate[] = [];
  const apply = (size: SizeRuleView["size"], patch: SizeUpdate["patch"]) => {
    steps.push({ size, patch });
    table[at(size)] = { ...table[at(size)], ...patch };
  };
  let pending = next.filter((r) => Object.keys(changedFields(table[at(r.size)], r)).length > 0);

  // Usual case: one request per size, in an order that keeps the table valid.
  for (;;) {
    const ready = pending.find((r) => !orderProblem(table.map((row) => (row.size === r.size ? r : row))));
    if (!ready) break;
    apply(ready.size, changedFields(table[at(ready.size)], ready));
    pending = pending.filter((r) => r.size !== ready.size);
  }

  // Numbers moving in opposite directions: one number at a time, raising from the biggest size down, then lowering from the smallest up.
  for (const field of NUMBERS) {
    const gap = (r: SizeRuleView) => (r[field] ?? 0) - (table[at(r.size)][field] ?? 0);
    const raise = pending.filter((r) => gap(r) > 0).reverse();
    for (const r of raise) apply(r.size, { [field]: r[field] });
    for (const r of pending.filter((r) => gap(r) < 0)) apply(r.size, { [field]: r[field] });
  }
  for (const r of pending) {
    const rest = changedFields(table[at(r.size)], r);
    if (Object.keys(rest).length) apply(r.size, rest);
  }
  return steps;
}

/* ---------------- Tax slabs ---------------- */

/** One row of the editor. Where a slab starts is not typed: it is where the one before it ends. */
export interface SlabRow {
  to: number | null;
  fixed: number;
  ratePercent: number;
}

export const emptySlabRows = (): SlabRow[] => [{ to: null, fixed: 0, ratePercent: 0 }];

export const slabRows = (slabs: TaxSlabView[]): SlabRow[] =>
  slabs.map((s) => ({ to: s.to === null ? null : Number(s.to), fixed: Number(s.fixed), ratePercent: Math.round(Number(s.rate) * 10_000) / 100 }));

export const slabFrom = (rows: SlabRow[], index: number): number => (index === 0 ? 0 : (rows[index - 1].to ?? 0));

export function slabRequest(rows: SlabRow[], label: string, effectiveFrom: string) {
  return {
    label: label.trim(),
    effectiveFrom,
    slabs: rows.map((r, i) => ({ from: slabFrom(rows, i).toFixed(2), to: r.to === null ? null : r.to.toFixed(2), fixed: r.fixed.toFixed(2), rate: (r.ratePercent / 100).toFixed(4) })),
  };
}

/** The first thing wrong, or null when the server will take it. */
export function slabProblem(rows: SlabRow[], label: string, effectiveFrom: string): string | null {
  const negative = rows.findIndex((r) => r.fixed < 0 || (r.to !== null && r.to < 0));
  if (negative >= 0) return `Slab ${negative + 1}: an amount cannot be negative.`;
  const rate = rows.findIndex((r) => !(r.ratePercent >= 0 && r.ratePercent <= 100));
  if (rate >= 0) return `Slab ${rate + 1}: the rate is from 0% to 100%.`;
  const parsed = createTaxSlabSetSchema.safeParse(slabRequest(rows, label, effectiveFrom));
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  if (issue.path[0] === "label") return "Give these slabs a name of at least 3 characters, for example Tax year 2026-27.";
  if (issue.path[0] === "effectiveFrom") return "Choose the date the slabs apply from.";
  const row = typeof issue.path[1] === "number" ? `Slab ${issue.path[1] + 1}: ` : "";
  return `${row}${issue.message}.`;
}

/* ---------------- Finance year ---------------- */

/** The first day (YYYY-MM-DD) of the finance year that `today` falls in. */
export function financeYearStartDay(startMonth: number, today: string): string {
  const [year, month] = today.split("-").map(Number);
  return `${month >= startMonth ? year : year - 1}-${String(startMonth).padStart(2, "0")}-01`;
}

/** "1 July 2026 to 30 June 2027" */
export function financeYearRange(startMonth: number, today: string): string {
  const first = Number(financeYearStartDay(startMonth, today).slice(0, 4));
  const long = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  // Day 0 of the next year's first month is the last day of this finance year.
  return `${long.format(Date.UTC(first, startMonth - 1, 1))} to ${long.format(Date.UTC(first + 1, startMonth - 1, 0))}`;
}
