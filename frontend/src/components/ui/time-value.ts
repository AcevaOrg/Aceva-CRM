/** The 12-hour parts of a 24-hour "HH:MM" and back (used by time-field.tsx). */
export type DayPeriod = "AM" | "PM";

export function splitClock(value: string): { hour: number; minute: number; period: DayPeriod } | null {
  const match = /^(\d{2}):(\d{2})/.exec(value);
  if (!match) return null;
  const h = Number(match[1]);
  const minute = Number(match[2]);
  if (h > 23 || minute > 59) return null;
  return { hour: h % 12 || 12, minute, period: h < 12 ? "AM" : "PM" };
}

/** 12 AM is midnight (00) and 12 PM is noon (12). */
export function joinClock(hour: number, minute: number, period: DayPeriod) {
  const h = (hour % 12) + (period === "PM" ? 12 : 0);
  return `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
