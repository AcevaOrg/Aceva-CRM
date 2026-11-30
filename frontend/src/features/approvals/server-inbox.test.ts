import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApprovalItem } from "./types";

async function load(liveModules: string) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_API_MODE", "mock");
  vi.stubEnv("NEXT_PUBLIC_LIVE_MODULES", liveModules);
  return import("./server-inbox");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const commission: ApprovalItem = {
  id: "commission:1",
  type: "commission",
  refId: "1",
  title: "Commission: Acme",
  requester: "ACV-0009",
  createdAt: "2026-11-27T05:00:00.000Z",
  href: "/sales/targets?tab=commission",
};

describe("serverTypes", () => {
  it("owns Won requests and commission lines only with Module 15 live", async () => {
    expect((await load("m15")).serverTypes()).toEqual(["won_deal", "commission"]);
    expect((await load("m5,m6")).serverTypes()).toEqual(["task_review", "extension", "scorecard", "dispute"]);
  });
});

describe("forInbox", () => {
  it("sends the Owner's commission decisions to the commission screen", async () => {
    const { forInbox } = await load("m15");
    expect(forInbox(commission, (p) => p === "sales.commission_approve_director").decideOnPage).toBe(true);
  });

  it("lets the Director decide in the inbox, and leaves other items alone", async () => {
    const { forInbox } = await load("m15");
    expect(forInbox(commission, (p) => p === "sales.commission_approve").decideOnPage).toBeUndefined();
    expect(forInbox({ ...commission, type: "won_deal" }, () => true).decideOnPage).toBeUndefined();
  });
});

describe("decisionProblem", () => {
  it("sends a Director's commission approval with nothing else, and wants a real reason to reject", async () => {
    const { decisionProblem } = await load("m15");
    expect(decisionProblem(commission, "approve", {})).toBeNull();
    expect(decisionProblem(commission, "reject", {})).toBe("A reason is required.");
    expect(decisionProblem(commission, "reject", { reason: " no  " })).toBe("Please give a reason of at least 5 characters.");
    expect(decisionProblem(commission, "reject", { reason: "Refunded" })).toBeNull();
  });

  it("never sends a decision that belongs on the commission screen", async () => {
    const { decisionProblem } = await load("m15");
    expect(decisionProblem({ ...commission, decideOnPage: true }, "approve", {})).toMatch(/commission screen/);
  });

  it("keeps the rating rule of task reviews", async () => {
    const { decisionProblem } = await load("m5");
    expect(decisionProblem({ ...commission, type: "task_review" }, "approve", {})).toMatch(/rating/);
    expect(decisionProblem({ ...commission, type: "task_review" }, "approve", { rating: 4 })).toBeNull();
  });
});
