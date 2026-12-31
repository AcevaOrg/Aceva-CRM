import { describe, expect, it } from "vitest";
import { addLine, balanceGap, cleanSections, copyProblem, parseAmount, removeLine, withTotals } from "./copy-logic";
import type { StatementLine, StatementSection, StatementType } from "./types";

const line = (key: string, amount: string, extra: Partial<StatementLine> = {}): StatementLine => ({ key, label: key, depth: 1, amount, ...extra });
const total = (key: string, amount = "0.00") => line(key, amount, { isTotal: true });
const sub = (key: string, amount = "0.00") => line(key, amount, { isSubtotal: true });
const amounts = (type: StatementType, sections: StatementSection[]) =>
  Object.fromEntries(withTotals(type, sections).flatMap((s) => s.lines.map((l) => [l.key, l.amount])));

describe("amounts typed by hand", () => {
  it("reads commas, brackets and minus signs, and refuses anything else", () => {
    expect(["1,250.5", "(300)", "-300", "0", "-0", ".5", "007"].map(parseAmount)).toEqual(["1250.50", "-300.00", "-300.00", "0.00", "0.00", "0.50", "7.00"]);
    for (const bad of ["", "abc", "1.234", "--5", "12-", "."]) expect(parseAmount(bad), bad).toBeNull();
  });
});

describe("totals of an edited copy", () => {
  it("balance sheet: each section adds up, and liabilities plus equity", () => {
    const sheet: StatementSection[] = [
      { title: "Assets", lines: [line("acc:bank", "100.10"), line("acc:laptops", "0.20"), total("total:assets")] },
      { title: "Liabilities", lines: [line("acc:loan", "40.00"), total("total:liabilities")] },
      { title: "Equity", lines: [line("acc:capital", "70.00"), line("eq:current-profit", "-9.70"), total("total:equity"), total("total:le")] },
    ];
    expect(amounts("balance-sheet", sheet)).toMatchObject({ "total:assets": "100.30", "total:liabilities": "40.00", "total:equity": "60.30", "total:le": "100.30" });
    expect(balanceGap(withTotals("balance-sheet", sheet))).toBeNull();
    const short = removeLine(sheet, 0, "acc:laptops");
    expect(balanceGap(withTotals("balance-sheet", short))).toBe("-0.20");
  });

  it("income statement: operating profit, then net profit with the other lines", () => {
    const income: StatementSection[] = [
      { title: "Revenue", lines: [line("acc:sales", "1000.00"), sub("sub:revenue")] },
      { title: "Operating expenses", lines: [line("acc:rent", "-400.00"), sub("sub:opex"), total("total:operating")] },
      { title: "Other income and costs", lines: [line("acc:interest", "-25.00"), total("total:net")] },
    ];
    expect(amounts("income", income)).toMatchObject({ "sub:revenue": "1000.00", "sub:opex": "-400.00", "total:operating": "600.00", "total:net": "575.00" });
    // A new expense line counts, because it goes above the subtotal
    const more = addLine("income", income, 1, "new:1", false);
    more[1].lines[1].amount = "-100";
    expect(amounts("income", more)).toMatchObject({ "sub:opex": "-500.00", "total:net": "475.00" });
  });

  it("cash flow: net change and closing cash", () => {
    const cash: StatementSection[] = [
      { title: "Operating activities", lines: [line("cf:profit", "500.00"), sub("sub:operating")] },
      { title: "Investing activities", lines: [line("acc:laptops", "-200.00"), sub("sub:investing")] },
      { title: "Financing activities", lines: [sub("sub:financing")] },
      { title: "Cash position", lines: [line("cf:fx", "5.00"), sub("cf:change"), line("cf:open", "1000.00"), total("cf:close")] },
    ];
    expect(amounts("cash-flow", cash)).toMatchObject({ "sub:operating": "500.00", "sub:investing": "-200.00", "sub:financing": "0.00", "cf:change": "305.00", "cf:close": "1305.00" });
  });

  it("changes in equity and comprehensive income; the opening figure stays as typed", () => {
    const equity: StatementSection[] = [
      { title: "Movements", lines: [sub("eq:open", "900.00"), line("eq:profit", "100.00"), line("eq:oci", "0.00"), sub("eq:tci"), line("eq:shares", "50.00"), line("eq:div", "-30.00"), total("eq:close")] },
    ];
    expect(amounts("equity", equity)).toMatchObject({ "eq:open": "900.00", "eq:tci": "100.00", "eq:close": "1020.00" });
    const comprehensive: StatementSection[] = [
      { title: "Profit or loss", lines: [line("ci:revenue", "100.00"), line("ci:costs", "-60.00"), sub("ci:profit")] },
      { title: "Other comprehensive income", lines: [line("ci:oci", "7.00"), total("ci:total")] },
    ];
    expect(amounts("comprehensive", comprehensive)).toMatchObject({ "ci:profit": "40.00", "ci:total": "47.00" });
  });

  it("a heading account's total adds its own lines, and the earlier period has its own totals", () => {
    const sheet: StatementSection[] = [
      {
        title: "Assets",
        lines: [
          line("hdr:fixed", ""),
          line("acc:a", "10.00", { compareAmount: "1.00" }),
          line("acc:b", "20.00", { compareAmount: "2.00" }),
          sub("sub:fixed"),
          line("acc:bank", "5.00", { compareAmount: "0.50" }),
          line("total:assets", "0.00", { isTotal: true, compareAmount: "0.00" }),
        ],
      },
    ];
    const done = withTotals("balance-sheet", sheet)[0].lines;
    expect(done.map((l) => [l.key, l.amount, l.compareAmount])).toEqual([
      ["hdr:fixed", "", undefined],
      ["acc:a", "10.00", "1.00"],
      ["acc:b", "20.00", "2.00"],
      ["sub:fixed", "30.00", undefined],
      ["acc:bank", "5.00", "0.50"],
      ["total:assets", "35.00", "3.50"],
    ]);
  });
});

describe("saving", () => {
  it("says what is wrong, then stores tidy lines without ledger links", () => {
    const sections: StatementSection[] = [{ title: " Revenue ", lines: [line("acc:1", "1,200", { label: " Sales ", accountId: "x", code: "4000" })] }];
    expect(copyProblem("", sections)).toBe("Give the copy a name.");
    expect(copyProblem("September", [{ title: "Revenue", lines: [line("acc:1", "12x", { label: "Sales" })] }])).toBe('"Sales": write the amount as a number, for example 1250.00.');
    expect(copyProblem("September", sections)).toBeNull();
    expect(cleanSections(sections)).toEqual([{ title: "Revenue", lines: [{ key: "acc:1", code: "4000", label: "Sales", depth: 1, amount: "1200.00" }] }]);
  });
});
