import { describe, expect, it } from "vitest";
import { LONG_SHIFT_MINUTES, nextDayWord, shiftMinutes, suggestedMorningEnd } from "./logic";

// Settings → Attendance schedule: the time picker keeps AM/PM when only the hour changes, so moving the end of 9 AM to 6 PM
// hours to "2" saves 7 PM to 2 PM (19 hours) instead of the official 7 PM to 2 AM. The form shows the length and offers the fix.
describe("official hours: length and the 2:00 PM slip", () => {
  it("measures the hours, running past midnight when the end is earlier than the start", () => {
    expect(shiftMinutes("19:00", "02:00")).toBe(7 * 60);
    expect(shiftMinutes("09:00", "18:00")).toBe(9 * 60);
    expect(shiftMinutes("19:00", "14:00")).toBe(19 * 60);
    expect(shiftMinutes("12:00", "11:59")).toBe(24 * 60 - 1);
    expect(LONG_SHIFT_MINUTES).toBe(12 * 60);
  });

  it("suggests 2:00 AM for 7 PM to 2 PM, and the morning time for other afternoon slips", () => {
    expect(suggestedMorningEnd("19:00", "14:00")).toBe("02:00");
    expect(suggestedMorningEnd("19:00", "15:30")).toBe("03:30");
    expect(suggestedMorningEnd("20:00", "18:00")).toBe("06:00");
  });

  it("suggests nothing for normal hours, or for long hours that already end in the morning", () => {
    expect(suggestedMorningEnd("19:00", "02:00")).toBeNull(); // the official hours
    expect(suggestedMorningEnd("12:00", "21:00")).toBeNull(); // 9 hours, a day shift
    expect(suggestedMorningEnd("12:00", "23:59")).toBeNull(); // 12 h less a minute: not long
    expect(suggestedMorningEnd("13:00", "02:00")).toBeNull(); // 13 hours, but already AM: nothing to swap
    expect(suggestedMorningEnd("14:00", "14:00")).toBeNull(); // same time: refused by the form anyway
    expect(suggestedMorningEnd("12:00", "12:30")).toBeNull(); // 30 minutes: not long
  });

  it("says 'the next morning' only for an end before noon", () => {
    expect(nextDayWord("02:00")).toBe("the next morning");
    expect(nextDayWord("11:59")).toBe("the next morning");
    expect(nextDayWord("12:00")).toBe("the next day");
    expect(nextDayWord("14:00")).toBe("the next day");
  });
});
