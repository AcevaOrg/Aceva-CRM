import { describe, expect, it } from "vitest";
import { partyProblem, PROJECT_CODE_RE, projectCodeProblem, suggestProjectCode } from "./quick-add-logic";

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
