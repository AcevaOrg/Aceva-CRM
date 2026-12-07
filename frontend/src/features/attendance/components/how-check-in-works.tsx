"use client";
/** The attendance rules in three steps, with today's real hours, so nobody has to guess them. */
import { Card } from "@/components/ui/card";
import { useWorkHours } from "../check-in-state";
import { endLabel, hoursLabel, onTimeUntilLabel, runsPastMidnight, weekdaysLabel } from "../logic";

export function HowCheckInWorks() {
  const hours = useWorkHours();
  if (!hours) return null;
  const steps = [
    { title: "Check in", text: `Only from ${hoursLabel(hours)}, ${weekdaysLabel(hours.weekdays)}.${runsPastMidnight(hours) ? " A night shift belongs to the day it starts, so a check-in after midnight counts for the evening before." : ""} It is closed on weekends and public holidays.` },
    { title: "Be on time", text: `Check in by ${onTimeUntilLabel(hours)}. After that the day is marked late.` },
    { title: "Check out", text: `Press Check out before ${endLabel(hours)}. At that time an open day closes automatically as “missed check-out”.` },
  ];
  return (
    <Card className="p-4 sm:p-5">
      <h2 className="text-[13px] font-semibold">How attendance works</h2>
      <ol className="mt-3 grid gap-4 sm:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className="flex gap-3">
            <span className="grid size-6 shrink-0 place-content-center rounded-full bg-zone-work/14 text-[12px] font-semibold tabular" aria-hidden>
              {i + 1}
            </span>
            <div>
              <p className="text-[13px] font-medium">{s.title}</p>
              <p className="text-[12.5px] text-muted-foreground">{s.text}</p>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}
