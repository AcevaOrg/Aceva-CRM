import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { monthRangeOf, weekRangeOf, type HoursPeriodView, type MyHoursResponse } from "@aceva/contracts";
import { HOURS_CARD_LABELS, hoursCards, NO_SCHEDULE } from "./hours-behind";
import { mockAttendanceApi } from "./api";
import { companyToday } from "@/lib/dates";

/**
 * The three hours cards on My attendance (docs/PLAN-UI-CLEANUP-HOURS-BEHIND.md H15 to H17): their names, figures and small lines,
 * and demo mode, which feeds them from the same calculation as the server.
 */

let viewerEmpId = "ACV-0006";
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/viewer")>()),
  getViewer: () => ({ can: () => true, employee: { empId: viewerEmpId } }),
}));
// The demo API waits a moment to look like a server; the tests do not need to wait.
vi.mock("@/lib/api/mock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/mock")>()),
  mock: async <T>(fn: () => T) => {
    const result = fn();
    return result === undefined ? result : structuredClone(result);
  },
}));

const H = 60;
const period = (over: Partial<HoursPeriodView> = {}): HoursPeriodView => ({
  from: "2026-12-14", to: "2026-12-20", requiredMinutes: 21 * H, workedMinutes: 15 * H, behindMinutes: 2 * H, leftTodayMinutes: 4 * H, aheadMinutes: 0, ...over,
});
const response = (over: Partial<MyHoursResponse> = {}): MyHoursResponse => ({
  date: "2026-12-16",
  serverTime: "2026-12-16T16:00:00.000Z",
  scheduleSet: true,
  week: period(),
  month: period({ from: "2026-12-01", to: "2026-12-31", requiredMinutes: 84 * H, workedMinutes: 78 * H, behindMinutes: 2 * H, leftTodayMinutes: 4 * H }),
  ...over,
});

describe("hours cards", () => {
  it("H15 three cards with exactly these names, in this order", () => {
    expect(hoursCards(response()).map((c) => c.label)).toEqual(["Weekly hours behind", "Monthly hours behind", "Total hours this month"]);
    expect(Object.values(HOURS_CARD_LABELS)).toEqual(["Weekly hours behind", "Monthly hours behind", "Total hours this month"]);
  });

  it("H1 on the weekly card: behind 2h large, then required and worked, left today and the week's dates", () => {
    const [week] = hoursCards(response());
    expect(week.value).toBe("2h 00m");
    expect(week.lines).toEqual(["Required 21h 00m · Worked 15h 00m", "Left today 4h 00m"]);
    expect(week.behind).toBe(true);
  });

  it("the monthly card says the same for the month, with the month's name", () => {
    const [, month] = hoursCards(response());
    expect(month.value).toBe("2h 00m");
    expect(month.lines).toEqual(["Required 84h 00m · Worked 78h 00m", "Left today 4h 00m"]);
  });

  it("H15 when not ahead, required - worked = behind + left today (the figures on the card add up)", () => {
    const r = response();
    for (const p of [r.week, r.month]) expect(p.requiredMinutes - p.workedMinutes).toBe(p.behindMinutes + p.leftTodayMinutes);
  });

  it("ahead: 0h behind plus 'Ahead by', and never 'Left today'", () => {
    const [week] = hoursCards(response({ week: period({ requiredMinutes: 21 * H, workedMinutes: 22 * H, behindMinutes: 0, leftTodayMinutes: 0, aheadMinutes: 1 * H }) }));
    expect(week.value).toBe("0h 00m");
    expect(week.lines).toEqual(["Required 21h 00m · Worked 22h 00m", "Ahead by 1h 00m"]);
    expect(week.behind).toBe(false);
  });

  it("on target with nothing left: no extra line", () => {
    const [week] = hoursCards(response({ week: period({ requiredMinutes: 14 * H, workedMinutes: 14 * H, behindMinutes: 0, leftTodayMinutes: 0 }) }));
    expect(week.lines).toEqual(["Required 14h 00m · Worked 14h 00m"]);
  });

  it("durations of an hour or more are shown in hours (never '75 min')", () => {
    const [week] = hoursCards(response({ week: period({ behindMinutes: 75, leftTodayMinutes: 30, requiredMinutes: 21 * H, workedMinutes: 21 * H - 105 }) }));
    expect(week.value).toBe("1h 15m");
    expect(week.lines[1]).toBe("Left today 0h 30m");
  });

  it("H16 no work schedule: the behind cards say 'No work schedule set' instead of a figure", () => {
    const cards = hoursCards(response({ scheduleSet: false }));
    expect(cards[0].value).toBe(NO_SCHEDULE);
    expect(cards[1].value).toBe(NO_SCHEDULE);
    expect(NO_SCHEDULE).toBe("No work schedule set");
    expect(cards[0].lines.join(" ")).not.toMatch(/Required|Behind|Ahead/);
  });

  it("H18 total hours this month is the month's worked figure (the running session included by the server)", () => {
    const total = hoursCards(response())[2];
    expect(total).toMatchObject({ label: "Total hours this month", value: "78h 00m", lines: [] });
  });
});

describe("demo mode (H17)", () => {
  // One frozen moment, so a running demo session does not move between two reads.
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date());
  });
  afterAll(() => vi.useRealTimers());

  it("serves the current week and month from the shared calculation; the figures add up", async () => {
    viewerEmpId = "ACV-0006";
    const h = await mockAttendanceApi.myHours();
    const today = companyToday();
    expect(h.date).toBe(today);
    expect(h.scheduleSet).toBe(true);
    expect({ from: h.week.from, to: h.week.to }).toEqual(weekRangeOf(today));
    expect({ from: h.month.from, to: h.month.to }).toEqual(monthRangeOf(today));
    for (const p of [h.week, h.month]) {
      expect(p.behindMinutes).toBeGreaterThanOrEqual(0);
      expect(p.leftTodayMinutes).toBeGreaterThanOrEqual(0);
      if (p.aheadMinutes === 0) expect(p.requiredMinutes - p.workedMinutes).toBe(p.behindMinutes + p.leftTodayMinutes);
      else expect(p.workedMinutes - p.requiredMinutes).toBe(p.aheadMinutes);
    }
    expect(hoursCards(h).map((c) => c.label)).toEqual(Object.values(HOURS_CARD_LABELS));
  });

  it("the Team 'Behind (month)' column matches the person's own monthly figure", async () => {
    viewerEmpId = "ACV-0006";
    const own = await mockAttendanceApi.myHours();
    viewerEmpId = "ACV-0004"; // the CTO, above the developer
    const month = today().slice(0, 7);
    const rows = await mockAttendanceApi.teamMonth(month);
    const row = rows.find((r) => r.empId === "ACV-0006");
    expect(row).toBeDefined();
    expect(row!.behindMinutes).toBe(own.month.behindMinutes);
    expect(rows.map((r) => r.empId)).not.toContain("ACV-0004");
  });

  it("before 2:00 AM Pakistan time the cards still count the day before (the company day)", async () => {
    viewerEmpId = "ACV-0006";
    vi.setSystemTime(new Date("2026-12-30T01:00:00+05:00"));
    try {
      const h = await mockAttendanceApi.myHours();
      expect(h.date).toBe("2026-12-29");
      expect({ from: h.week.from, to: h.week.to }).toEqual(weekRangeOf("2026-12-29"));
    } finally {
      vi.setSystemTime(new Date());
    }
  });
});

/** The working day changes at 2:00 AM Pakistan time, as on every screen. */
function today() {
  return companyToday();
}
