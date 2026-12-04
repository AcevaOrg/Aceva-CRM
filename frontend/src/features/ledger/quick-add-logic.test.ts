import { describe, expect, it } from "vitest";
import { accountProblem, partyProblem, PROJECT_CODE_RE, projectCodeProblem, suggestAccountCode, suggestProjectCode } from "./quick-add-logic";

describe("a project code made from the name", () => {
  it("writes the words in capitals joined by dashes", () => {
    expect(suggestProjectCode("Acme website v2")).toBe("ACME-WEBSITE-V2");
    expect(suggestProjectCode("  Mobile app v2  ")).toBe("MOBILE-APP-V2");
  });

  it("drops symbols and accents-free punctuation, and never starts or ends with a dash", () => {
    expect(suggestProjectCode("Q4 -- Marketing (Karachi)!")).toBe("Q4-MARKETING-KARACHI");
    expect(suggestProjectCode("***")).toBe("");
    expect(suggestProjectCode("")).toBe("");
    expect(suggestProjectCode("A")).toBe("");
  });

  it("stops at 20 characters without leaving a dash at the end", () => {
    const code = suggestProjectCode("Annual hosting prepayment for every client");
    expect(code.length).toBeLessThanOrEqual(20);
    expect(code.endsWith("-")).toBe(false);
    expect(code).toBe("ANNUAL-HOSTING-PREPA");
  });

  it("always gives a code the server accepts (or nothing)", () => {
    for (const n of ["Acme", "Q4 Marketing", "A", "Big Project With A Very Long Name Indeed"]) {
      const c = suggestProjectCode(n);
      expect(c === "" || PROJECT_CODE_RE.test(c), n).toBe(true);
    }
  });
});

describe("what is wrong with a project code", () => {
  it("accepts what the server accepts", () => {
    for (const c of ["AB", "ACME-WEB", "acme_web", "A1-B2_C3", "X".repeat(20)]) expect(projectCodeProblem(c), c).toBeUndefined();
  });

  it("explains an empty, too short, too long or odd code", () => {
    expect(projectCodeProblem("")).toMatch(/short code/i);
    expect(projectCodeProblem("   ")).toMatch(/short code/i);
    for (const c of ["A", "X".repeat(21), "has space", "dots.not.ok", "été"]) expect(projectCodeProblem(c), c).toMatch(/2 to 20/);
  });
});

describe("what is wrong with a new client or vendor", () => {
  it("needs a name of at least two letters", () => {
    expect(partyProblem("", "")).toMatch(/name/i);
    expect(partyProblem(" A ", "")).toMatch(/name/i);
    expect(partyProblem("Al", "")).toBeUndefined();
  });

  it("takes the email as optional, but a wrong one is explained", () => {
    expect(partyProblem("Example Technologies", "")).toBeUndefined();
    expect(partyProblem("Example Technologies", "accounts@example.com")).toBeUndefined();
    expect(partyProblem("Example Technologies", "accounts@")).toMatch(/valid email/i);
    expect(partyProblem("Example Technologies", "no spaces@example.com")).toMatch(/valid email/i);
  });
});

describe("the next free account code in a group", () => {
  const chart = [
    { code: "5200", group: "expense" },
    { code: "5400", group: "expense" },
    { code: "5700", group: "expense" },
    { code: "1100", group: "asset" },
    { code: "4100", group: "income" },
    { code: "51000", group: "expense" },
  ];

  it("is one above the highest code of that group", () => {
    expect(suggestAccountCode(chart, "expense")).toBe("5701");
    expect(suggestAccountCode(chart, "asset")).toBe("1101");
    expect(suggestAccountCode(chart, "income")).toBe("4101");
  });

  it("starts a group that has no accounts at its first digit and 001", () => {
    expect(suggestAccountCode(chart, "liability")).toBe("2001");
    expect(suggestAccountCode([], "equity")).toBe("3001");
    expect(suggestAccountCode([], "expense")).toBe("5001");
  });

  it("skips a code that is already taken, even one of another group's list", () => {
    expect(suggestAccountCode([...chart, { code: "5701", group: "expense" }, { code: "5702", group: "expense" }], "expense")).toBe("5703");
    expect(suggestAccountCode([{ code: "5000", group: "expense" }, { code: "5001", group: "asset" }], "expense")).toBe("5002");
  });

  it("goes back to a gap when the top of the range is used, and gives nothing when the range is full", () => {
    const top = [{ code: "5999", group: "expense" }];
    expect(suggestAccountCode(top, "expense")).toBe("5001");
    const full = Array.from({ length: 999 }, (_, i) => ({ code: String(5001 + i), group: "expense" }));
    expect(suggestAccountCode(full, "expense")).toBe("");
  });

  it("always gives a code the server accepts for that group (or nothing)", () => {
    for (const g of ["asset", "liability", "equity", "income", "expense"] as const) {
      const c = suggestAccountCode(chart, g);
      expect(accountProblem(c, "Courier charges", g), g).toBeUndefined();
    }
  });
});

describe("what is wrong with a new account", () => {
  it("accepts a good name and a code that matches the group", () => {
    expect(accountProblem("5701", "Courier charges", "expense")).toBeUndefined();
    expect(accountProblem("510000", "Big code", "expense")).toBeUndefined();
    expect(accountProblem(" 1101 ", "Petty cash", "asset")).toBeUndefined();
  });

  it("needs a name of at least two letters", () => {
    expect(accountProblem("5701", "", "expense")).toMatch(/name/i);
    expect(accountProblem("5701", " x ", "expense")).toMatch(/name/i);
  });

  it("refuses a code of the wrong length, the wrong first digit, or letters, in plain words", () => {
    expect(accountProblem("570", "Courier", "expense")).toMatch(/4 to 6 digits/);
    expect(accountProblem("5701234", "Courier", "expense")).toMatch(/4 to 6 digits/);
    expect(accountProblem("6701", "Courier", "expense")).toMatch(/4 to 6 digits/);
    expect(accountProblem("57A1", "Courier", "expense")).toMatch(/4 to 6 digits/);
    expect(accountProblem("1701", "Courier", "expense")).toMatch(/starts with 5/);
    expect(accountProblem("5701", "Cash box", "asset")).toMatch(/starts with 1/);
  });
});
