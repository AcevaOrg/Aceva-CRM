import { describe, expect, it } from "vitest";
import { MAX_SEPARATE_POPUPS, newArrivals, popupPlan } from "./notification-popups";
import type { Notification } from "./types";

const n = (id: string, over: Partial<Notification> = {}): Notification => ({
  id,
  empId: "ACV-0001",
  type: "task_assigned",
  title: `Title ${id}`,
  at: `2026-12-04T10:0${id}:00.000Z`,
  read: false,
  essential: false,
  ...over,
});

describe("newArrivals", () => {
  it("is what was not there at the last look, oldest first", () => {
    const seen = new Set(["1"]);
    expect(newArrivals(seen, [n("3"), n("2"), n("1")]).map((x) => x.id)).toEqual(["2", "3"]);
  });

  it("is nothing when nothing changed", () => {
    expect(newArrivals(new Set(["1", "2"]), [n("2"), n("1")])).toEqual([]);
  });

  it("leaves out one that is already read (it was read elsewhere before this tab looked)", () => {
    expect(newArrivals(new Set(), [n("1", { read: true }), n("2")]).map((x) => x.id)).toEqual(["2"]);
  });

  it("does not touch the list it was given", () => {
    const list = [n("3"), n("2")];
    newArrivals(new Set(), list);
    expect(list.map((x) => x.id)).toEqual(["3", "2"]);
  });
});

describe("popupPlan", () => {
  it("shows nothing for nothing", () => {
    expect(popupPlan([], "/tasks")).toEqual({ kind: "none" });
  });

  it("shows one pop-up each for a few", () => {
    const three = [n("1"), n("2"), n("3")];
    expect(three).toHaveLength(MAX_SEPARATE_POPUPS);
    expect(popupPlan(three, "/tasks")).toEqual({ kind: "each", items: three });
  });

  it("shows one summary for a burst, so a screen is never flooded", () => {
    expect(popupPlan([n("1"), n("2"), n("3"), n("4")], "/tasks")).toEqual({ kind: "summary", count: 4 });
  });

  it("shows nothing for the page the person is already looking at", () => {
    const here = "/messages?c=abc";
    expect(popupPlan([n("1", { link: here })], here)).toEqual({ kind: "none" });
    expect(popupPlan([n("1", { link: here }), n("2", { link: "/approvals" })], here)).toEqual({ kind: "each", items: [n("2", { link: "/approvals" })] });
  });

  it("counts the burst without the page the person is on", () => {
    const here = "/messages?c=abc";
    const five = [n("1", { link: here }), n("2"), n("3"), n("4"), n("5")];
    expect(popupPlan(five, here)).toEqual({ kind: "summary", count: 4 });
  });

  it("still shows one with no link (it opens the notifications page)", () => {
    expect(popupPlan([n("1")], "/notifications")).toEqual({ kind: "each", items: [n("1")] });
  });
});
