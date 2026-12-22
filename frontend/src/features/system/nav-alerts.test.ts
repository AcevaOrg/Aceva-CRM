import { describe, expect, it } from "vitest";
import { badgeText, navBadge, sectionOf, seenHere, unreadBySection, unreadMessages } from "./nav-alerts";
import type { Notification } from "./types";

const notice = (link: string | undefined, read = false): Notification => ({ id: `${link}-${read}`, type: "task_assigned", title: "t", link, at: "2026-12-17T10:00:00.000Z", read, essential: false });

describe("which side bar entry a notification belongs to", () => {
  it("follows the link, down to pages under the entry", () => {
    // every link the server sends today
    const links: Array<[string, string]> = [
      ["/tasks", "/tasks"],
      ["/approvals", "/approvals"],
      ["/leave", "/leave"],
      ["/attendance", "/attendance"],
      ["/payroll/payslips", "/payroll"],
      ["/payroll?month=2026-11", "/payroll"],
      ["/performance", "/performance"],
      ["/messages/c1?m=m9", "/messages"],
      ["/meetings/abc", "/meetings"],
      ["/announcements", "/announcements"],
      ["/finance/close", "/finance/close"],
      ["/billing", "/billing"],
      ["/billing/invoices/12", "/billing"],
      ["/billing/subscriptions", "/billing/subscriptions"],
      ["/sales", "/sales"],
      ["/sales/leads/4", "/sales/leads"],
      ["/sales/deals/9", "/sales/pipeline"],
      ["/sales/reports?date=2026-12-17", "/sales/reports"],
      ["/activity?tab=alerts", "/activity"],
      ["/audit", "/audit"],
      ["/integrations", "/integrations"],
      ["/settings?section=backups", "/settings"],
    ];
    for (const [link, section] of links) expect(sectionOf(link), link).toBe(section);
  });

  it("gives no entry to the Home page, a missing link or an outside address", () => {
    for (const link of [undefined, "", "/", "https://example.com/tasks"]) expect(sectionOf(link), String(link)).toBeNull();
  });

  it("counts only the unread ones", () => {
    const list = [notice("/tasks"), notice("/tasks", true), notice("/messages/c1"), notice("/messages/c2"), notice("/"), notice(undefined)];
    expect(unreadBySection(list)).toEqual({ "/tasks": 1, "/messages": 2 });
  });
});

describe("when a notification has been seen", () => {
  it("is seen on its own page and on the section's page", () => {
    expect(seenHere("/tasks", "/tasks", "")).toBe(true);
    expect(seenHere("/billing/invoices/12", "/billing/invoices/12", "")).toBe(true);
    expect(seenHere("/billing/invoices/12", "/billing", "")).toBe(true);
    expect(seenHere("/billing/invoices/12", "/billing/invoices/13", "")).toBe(false);
    expect(seenHere("/sales/deals/9", "/sales/pipeline", "")).toBe(true);
    expect(seenHere("/tasks", "/leave", "")).toBe(false);
  });

  it("asks for the named tab or settings section", () => {
    expect(seenHere("/settings?section=backups", "/settings", "")).toBe(false);
    expect(seenHere("/settings?section=backups", "/settings", "section=company")).toBe(false);
    expect(seenHere("/settings?section=backups", "/settings", "section=backups")).toBe(true);
    expect(seenHere("/activity?tab=alerts", "/activity", "tab=alerts")).toBe(true);
    // a date in the link does not matter
    expect(seenHere("/sales/reports?date=2026-12-17", "/sales/reports", "")).toBe(true);
  });

  it("sees a message only when its own conversation is open", () => {
    expect(seenHere("/messages/c1?m=m9", "/messages", "")).toBe(false);
    expect(seenHere("/messages/c1?m=m9", "/messages/c2", "")).toBe(false);
    expect(seenHere("/messages/c1?m=m9", "/messages/c1", "")).toBe(true);
  });

  it("never marks a Home or link-less notification by itself", () => {
    expect(seenHere("/", "/", "")).toBe(false);
    expect(seenHere(undefined, "/tasks", "")).toBe(false);
  });
});

describe("the number on each entry", () => {
  const sources = { notices: { "/tasks": 2, "/messages": 1, "/approvals": 4 }, messages: 5, approvals: 3, total: 9 };

  it("takes messages and approvals from their own counts", () => {
    expect(navBadge("/messages", sources)).toBe(5);
    expect(navBadge("/approvals", sources)).toBe(3);
    expect(navBadge("/tasks", sources)).toBe(2);
    expect(navBadge("/notifications", sources)).toBe(9);
    expect(navBadge("/leave", sources)).toBe(0);
  });

  it("falls back to notifications when nothing is unread or waiting", () => {
    expect(navBadge("/messages", { ...sources, messages: 0 })).toBe(1);
    expect(navBadge("/approvals", { ...sources, approvals: 0 })).toBe(4);
  });

  it("adds up the conversations and caps a long number", () => {
    expect(unreadMessages([{ unread: 2 }, { unread: 0 }, { unread: 3 }])).toBe(5);
    expect(badgeText(7)).toBe("7");
    expect(badgeText(120)).toBe("99+");
  });
});
