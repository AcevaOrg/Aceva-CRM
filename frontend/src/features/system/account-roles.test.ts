import { describe, expect, it } from "vitest";
import { candidatesForRole, groupWords, ROLE_USE, rolesWithoutAccount, type RoleCandidate } from "./account-roles";

const acc = (over: Partial<RoleCandidate> & { code: string }): RoleCandidate => ({
  id: `id-${over.code}`,
  name: `Account ${over.code}`,
  group: "liability",
  currency: "PKR",
  isBank: false,
  isHeader: false,
  active: true,
  systemRole: null,
  ...over,
});

const payable = { role: "accounts_payable", groups: ["liability"], account: null };

describe("which accounts can take a role", () => {
  it("offers active PKR accounts of the right group, in code order", () => {
    const list = [acc({ code: "2300" }), acc({ code: "2100" }), acc({ code: "2200" })];
    expect(candidatesForRole(payable, list).map((a) => a.code)).toEqual(["2100", "2200", "2300"]);
  });

  it("leaves out what the server refuses: wrong group, bank, heading, USD, archived", () => {
    const list = [
      acc({ code: "1200", group: "asset" }),
      acc({ code: "2000", isHeader: true }),
      acc({ code: "2050", isBank: true }),
      acc({ code: "2060", currency: "USD" }),
      acc({ code: "2070", active: false }),
      acc({ code: "2100" }),
    ];
    expect(candidatesForRole(payable, list).map((a) => a.code)).toEqual(["2100"]);
  });

  it("leaves out an account that already has another role, but keeps the one that holds this role", () => {
    const list = [acc({ code: "2100", systemRole: "accounts_payable" }), acc({ code: "2200", systemRole: "salary_payable" }), acc({ code: "2300" })];
    expect(candidatesForRole({ ...payable, account: { id: "id-2100" } }, list).map((a) => a.code)).toEqual(["2100", "2300"]);
  });

  it("accepts either group for a role that allows two (exchange gain or loss)", () => {
    const fx = { role: "fx_gain_loss", groups: ["income", "expense"], account: null };
    const list = [acc({ code: "4900", group: "income" }), acc({ code: "5900", group: "expense" }), acc({ code: "2100" })];
    expect(candidatesForRole(fx, list).map((a) => a.code)).toEqual(["4900", "5900"]);
  });

  it("sorts codes by number, not by letters", () => {
    expect(candidatesForRole(payable, [acc({ code: "2100" }), acc({ code: "299" }), acc({ code: "21000" })]).map((a) => a.code)).toEqual(["299", "2100", "21000"]);
  });
});

describe("the role list", () => {
  it("finds the roles with no account", () => {
    const roles = [{ role: "a", account: null }, { role: "b", account: { id: "x" } }, { role: "c", account: null }];
    expect(rolesWithoutAccount(roles).map((r) => r.role)).toEqual(["a", "c"]);
  });

  it("writes the groups in words", () => {
    expect(groupWords(["liability"])).toBe("liability");
    expect(groupWords(["income", "expense"])).toBe("income or expense");
  });

  it("explains every role the server has", () => {
    for (const role of ["accounts_receivable", "accounts_payable", "salary_expense", "salary_payable", "tax_payable", "payroll_deductions", "employee_advances", "fx_gain_loss"]) {
      expect(ROLE_USE[role], role).toBeTruthy();
    }
  });
});
