/**
 * What the three hours cards on My attendance say (docs/PLAN-UI-CLEANUP-HOURS-BEHIND.md, Part A). The figures come from the server
 * (GET /attendance/me/hours) or, in demo mode, from the same calculation in the contracts (attendance-hours.ts); this only words them.
 */
import type { HoursPeriodView, MyHoursResponse } from "@aceva/contracts";
import { hoursMinutes } from "./logic";

export const HOURS_CARD_LABELS = {
  week: "Weekly hours behind",
  month: "Monthly hours behind",
  total: "Total hours this month",
} as const;

export const NO_SCHEDULE = "No work schedule set";

export interface HoursCardText {
  key: keyof typeof HOURS_CARD_LABELS;
  label: string;
  /** The large figure. */
  value: string;
  /** Small lines under it, in order: only figures (the card's name already says which week or month). */
  lines: string[];
  /** Behind more than zero (the words also say so: colour is never the only signal). */
  behind: boolean;
}

function behindCard(key: "week" | "month", p: HoursPeriodView, scheduleSet: boolean): HoursCardText {
  if (!scheduleSet) return { key, label: HOURS_CARD_LABELS[key], value: NO_SCHEDULE, lines: [], behind: false };
  const lines = [`Required ${hoursMinutes(p.requiredMinutes)} · Worked ${hoursMinutes(p.workedMinutes)}`];
  if (p.aheadMinutes > 0) lines.push(`Ahead by ${hoursMinutes(p.aheadMinutes)}`);
  else if (p.leftTodayMinutes > 0) lines.push(`Left today ${hoursMinutes(p.leftTodayMinutes)}`);
  return { key, label: HOURS_CARD_LABELS[key], value: hoursMinutes(p.behindMinutes), lines, behind: p.behindMinutes > 0 };
}

/** The three cards, in screen order. */
export function hoursCards(h: Pick<MyHoursResponse, "scheduleSet" | "week" | "month">): HoursCardText[] {
  return [
    behindCard("week", h.week, h.scheduleSet),
    behindCard("month", h.month, h.scheduleSet),
    { key: "total", label: HOURS_CARD_LABELS.total, value: hoursMinutes(h.month.workedMinutes), lines: [], behind: false },
  ];
}
