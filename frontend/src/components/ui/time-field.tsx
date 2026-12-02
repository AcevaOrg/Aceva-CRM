"use client";
/**
 * Time and date-time inputs on a 12-hour clock. The browser's own time inputs follow the computer's settings and can show
 * 21:00, so the hour, the minute and AM / PM are picked here instead. The VALUE stays what those inputs used:
 * "HH:MM" (24-hour) for a time and "YYYY-MM-DDTHH:MM" for a date and time, "" when empty.
 */
import * as React from "react";
import { cn } from "@/lib/utils";
import { Input, inputClass } from "./input";
import { joinClock, splitClock, type DayPeriod } from "./time-value";

const pad = (n: number) => String(n).padStart(2, "0");
const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const selectClass = cn(inputClass, "w-auto min-w-0 px-2 text-foreground tabular");

export function TimeField({
  id,
  value,
  onChange,
  onBlur,
  disabled,
  clearable,
  minuteStep = 1,
  invalid,
  className,
  "aria-label": label = "Time",
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  disabled?: boolean;
  /** The time may be left empty (the hour list offers "--"). */
  clearable?: boolean;
  /** Minutes offered, for example 15. The current minute is always offered. */
  minuteStep?: number;
  invalid?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const time = splitClock(value);
  const minutes = React.useMemo(() => {
    const list = Array.from({ length: Math.ceil(60 / minuteStep) }, (_, i) => i * minuteStep);
    return time && !list.includes(time.minute) ? [...list, time.minute].sort((a, b) => a - b) : list;
  }, [minuteStep, time]);

  return (
    <div role="group" aria-label={label} className={cn("flex items-center gap-1", className)} onBlur={onBlur}>
      <select
        id={id}
        aria-label={`${label}: hour`}
        aria-invalid={invalid || undefined}
        className={selectClass}
        disabled={disabled}
        value={time?.hour ?? ""}
        onChange={(e) => {
          if (!e.target.value) return onChange("");
          const hour = Number(e.target.value);
          // The first pick guesses office hours: 7 to 11 in the morning, 12 and 1 to 6 in the afternoon.
          onChange(joinClock(hour, time?.minute ?? 0, time?.period ?? (hour >= 7 && hour <= 11 ? "AM" : "PM")));
        }}
      >
        {(!time || clearable) && <option value="">--</option>}
        {HOURS.map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </select>
      <span aria-hidden className="text-muted-foreground">
        :
      </span>
      <select
        aria-label={`${label}: minute`}
        aria-invalid={invalid || undefined}
        className={selectClass}
        disabled={disabled || !time}
        value={time?.minute ?? ""}
        onChange={(e) => time && onChange(joinClock(time.hour, Number(e.target.value), time.period))}
      >
        {!time && <option value="">--</option>}
        {minutes.map((m) => (
          <option key={m} value={m}>
            {pad(m)}
          </option>
        ))}
      </select>
      <select
        aria-label={`${label}: AM or PM`}
        aria-invalid={invalid || undefined}
        className={selectClass}
        disabled={disabled || !time}
        value={time?.period ?? "AM"}
        onChange={(e) => time && onChange(joinClock(time.hour, time.minute, e.target.value as DayPeriod))}
      >
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </div>
  );
}

/** A date input followed by a 12-hour TimeField. Choosing a date first fills in `defaultTime`. */
export function DateTimeField({
  id,
  value,
  onChange,
  onBlur,
  min,
  max,
  disabled,
  defaultTime = "18:00",
  "aria-label": label = "Date and time",
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  /** "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD"; the date part limits the calendar. */
  min?: string;
  max?: string;
  disabled?: boolean;
  defaultTime?: string;
  "aria-label"?: string;
}) {
  const [date = "", time = ""] = value.split("T");
  return (
    <div className="flex flex-wrap items-center gap-2" onBlur={onBlur}>
      <Input
        id={id}
        type="date"
        aria-label={`${label}: date`}
        className="w-auto min-w-36 flex-1"
        min={min?.slice(0, 10)}
        max={max?.slice(0, 10)}
        disabled={disabled}
        value={date}
        onChange={(e) => onChange(e.target.value ? `${e.target.value}T${time || defaultTime}` : "")}
      />
      <TimeField aria-label={`${label}: time`} disabled={disabled || !date} value={time} onChange={(t) => onChange(`${date}T${t || defaultTime}`)} />
    </div>
  );
}
