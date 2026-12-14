import { describe, expect, it } from "vitest";
import {
  companyDayDate,
  companyDayIso,
  companyDaysUntil,
  companyDayLabel,
  companyTodayDate,
  dueInfo,
  greeting,
  hoursIntoCompanyDay,
  companyDayNumber,
  companyMonthKey,
  companyToday,
  formatWeekdayLong,
  isSameCompanyDay,
  pkCalendarDay,
} from "./dates";

const at = (iso: string) => new Date(iso);

describe("companyToday", () => {
  it.each([
    ["2026-12-11T01:00:00+05:00", "2026-12-10"],
    ["2026-12-11T01:59:59.999+05:00", "2026-12-10"],
    ["2026-12-11T02:00:00+05:00", "2026-12-11"],
    ["2026-12-10T19:00:00+05:00", "2026-12-10"],
    ["2026-12-10T23:59:00+05:00", "2026-12-10"],
  ])("%s -> %s", (iso, day) => {
    expect(companyToday(at(iso))).toBe(day);
  });
  it("accepts a number and an ISO string", () => {
    expect(companyToday(at("2026-12-11T01:00:00+05:00").getTime())).toBe("2026-12-10");
    expect(companyToday("2026-12-11T01:00:00+05:00")).toBe("2026-12-10");
  });
  it("defaults to now", () => {
    expect(companyToday()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("companyMonthKey", () => {
  it("1:30 AM on 1 Jan is December", () => {
    expect(companyMonthKey(at("2027-01-01T01:30:00+05:00"))).toBe("2026-12");
  });
  it("2:00 AM on 1 Jan is January", () => {
    expect(companyMonthKey(at("2027-01-01T02:00:00+05:00"))).toBe("2027-01");
  });
});

describe("pkCalendarDay", () => {
  it.each([
    ["2026-12-11T01:00:00+05:00", "2026-12-11"],
    ["2026-12-11T00:00:00+05:00", "2026-12-11"],
    ["2026-12-10T23:59:00+05:00", "2026-12-10"],
  ])("%s -> %s", (iso, day) => {
    expect(pkCalendarDay(at(iso))).toBe(day);
  });
});

describe("isSameCompanyDay", () => {
  it("23:00 on the 10th and 01:00 on the 11th are the same company day", () => {
    expect(isSameCompanyDay(at("2026-12-10T23:00:00+05:00"), at("2026-12-11T01:00:00+05:00"))).toBe(true);
  });
  it("01:00 and 03:00 on the 11th are different", () => {
    expect(isSameCompanyDay(at("2026-12-11T01:00:00+05:00"), at("2026-12-11T03:00:00+05:00"))).toBe(false);
  });
});

describe("companyDayNumber", () => {
  it("is NaN for an invalid date", () => {
    expect(companyDayNumber("not a date")).toBeNaN();
    expect(companyDayNumber(new Date("nope"))).toBeNaN();
  });
  it("is whole days since 1970-01-01 and steps at 2 AM", () => {
    const before = companyDayNumber(at("2026-12-11T01:59:59.999+05:00"));
    const after = companyDayNumber(at("2026-12-11T02:00:00+05:00"));
    expect(after - before).toBe(1);
    expect(Number.isInteger(before)).toBe(true);
    expect(after).toBe(Date.parse("2026-12-11T00:00:00Z") / 86_400_000);
  });
  it("two invalid dates are never the same day", () => {
    expect(isSameCompanyDay("x", "y")).toBe(false);
  });
});

describe("companyDayDate", () => {
  it("1:30 AM on the 11th shows as Thursday 10 December", () => {
    expect(formatWeekdayLong(companyDayDate(at("2026-12-11T01:30:00+05:00")))).toBe("Thursday 10 December");
  });
  it("2:30 AM on the 11th shows as Friday 11 December", () => {
    expect(formatWeekdayLong(companyDayDate(at("2026-12-11T02:30:00+05:00")))).toBe("Friday 11 December");
  });
});

describe("greeting (Pakistan clock, evening until 2 AM)", () => {
  it.each([
    ["2026-12-11T01:00:00+05:00", "Good evening"],
    ["2026-12-11T01:59:00+05:00", "Good evening"],
    ["2026-12-11T02:30:00+05:00", "Good morning"],
    ["2026-12-11T11:59:00+05:00", "Good morning"],
    ["2026-12-11T13:00:00+05:00", "Good afternoon"],
    ["2026-12-11T19:00:00+05:00", "Good evening"],
  ])("%s -> %s", (iso, text) => {
    expect(greeting(at(iso))).toBe(text);
  });
});

describe("dueInfo (company days)", () => {
  const now = at("2026-12-11T01:00:00+05:00");
  it("a 1:30 AM deadline at 1 AM is today", () => {
    const r = dueInfo(at("2026-12-11T01:30:00+05:00"), now);
    expect(r.tone).toBe("today");
    expect(r.label).toMatch(/^Today 1:30\s?AM$/i);
  });
  it("11 PM the night before is overdue today", () => {
    expect(dueInfo(at("2026-12-10T23:00:00+05:00"), now)).toEqual({ label: "Overdue today", tone: "overdue" });
  });
  it("8 PM on the 11th is tomorrow", () => {
    expect(dueInfo(at("2026-12-11T20:00:00+05:00"), now)).toEqual({ label: "Tomorrow", tone: "soon" });
  });
  it("8 PM on the 9th is 1 day overdue", () => {
    expect(dueInfo(at("2026-12-09T20:00:00+05:00"), now)).toEqual({ label: "1 day overdue", tone: "overdue" });
  });
  it("at 2:30 AM the 11th, 8 PM on the 11th is today", () => {
    expect(dueInfo(at("2026-12-11T20:00:00+05:00"), at("2026-12-11T02:30:00+05:00")).tone).toBe("today");
  });
});

describe("companyDayLabel", () => {
  const now = at("2026-12-11T01:00:00+05:00");
  it("today, yesterday", () => {
    expect(companyDayLabel(at("2026-12-10T20:00:00+05:00"), now)).toBe("Today");
    expect(companyDayLabel(at("2026-12-09T23:00:00+05:00"), now)).toBe("Yesterday");
    expect(companyDayLabel(at("2026-12-10T01:30:00+05:00"), now)).toBe("Yesterday");
  });
  it("older dates use the default and a custom formatter", () => {
    const old = at("2026-12-08T21:00:00+05:00");
    expect(companyDayLabel(old, now)).toBe("8 Dec 2026");
    expect(companyDayLabel(old, now, formatWeekdayLong)).toBe("Tuesday 8 December");
  });
});

describe("companyDaysUntil", () => {
  const now = at("2026-12-11T01:00:00+05:00");
  it("same, next and previous day", () => {
    expect(companyDaysUntil(at("2026-12-10T23:00:00+05:00"), now)).toBe(0);
    expect(companyDaysUntil(at("2026-12-11T20:00:00+05:00"), now)).toBe(1);
    expect(companyDaysUntil(at("2026-12-09T20:00:00+05:00"), now)).toBe(-1);
  });
  it("steps at exactly 2:00 AM", () => {
    expect(companyDaysUntil(at("2026-12-11T01:59:59.999+05:00"), now)).toBe(0);
    expect(companyDaysUntil(at("2026-12-11T02:00:00+05:00"), now)).toBe(1);
  });
});

describe("companyDayIso", () => {
  it("1:30 AM on the 11th is the 10th", () => {
    expect(companyDayIso(at("2026-12-11T01:30:00+05:00"))).toBe("2026-12-10");
  });
});

describe("companyTodayDate", () => {
  it("is local midnight of the company day (checked with local getters)", () => {
    const d = companyTodayDate(at("2026-12-11T01:00:00+05:00"));
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 11, 10]);
    expect([d.getHours(), d.getMinutes()]).toEqual([0, 0]);
  });
});

describe("hoursIntoCompanyDay", () => {
  it.each([
    ["2026-12-10T19:00:00+05:00", 19],
    ["2026-12-11T01:00:00+05:00", 25],
    ["2026-12-11T01:30:00+05:00", 25.5],
    ["2026-12-11T02:00:00+05:00", 2],
  ])("%s -> %s", (iso, hours) => {
    expect(hoursIntoCompanyDay(at(iso))).toBe(hours);
  });
});

describe("pkCalendarDay vs companyToday after midnight (company-day change)", () => {
  it("01:30 PKT on 13 Dec is calendar 2026-12-13 but company 2026-12-12", () => {
    expect(pkCalendarDay(at("2026-12-13T01:30:00+05:00"))).toBe("2026-12-13");
    expect(companyToday(at("2026-12-13T01:30:00+05:00"))).toBe("2026-12-12");
  });
  it("01:59:59 and 02:00 PKT: calendar day the same, company day switches", () => {
    expect(pkCalendarDay(at("2026-12-13T01:59:59+05:00"))).toBe("2026-12-13");
    expect(pkCalendarDay(at("2026-12-13T02:00:00+05:00"))).toBe("2026-12-13");
    expect(companyToday(at("2026-12-13T02:00:00+05:00"))).toBe("2026-12-13");
  });
  it("20:00 UTC on 31 Dec is 01:00 on 1 Jan PKT: calendar 2027-01-01, company December", () => {
    expect(pkCalendarDay(at("2026-12-31T20:00:00Z"))).toBe("2027-01-01");
    expect(companyMonthKey(at("2026-12-31T20:00:00Z"))).toBe("2026-12");
  });
});
