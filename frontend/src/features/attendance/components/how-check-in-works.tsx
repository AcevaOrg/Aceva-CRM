"use client";
/** The attendance rules in four steps, with today's real hours, so nobody has to guess them (attendance sessions). */
import { Card } from "@/components/ui/card";
import { useRegularMinutes, useWorkHours } from "../check-in-state";
import { hoursLabel, hoursMinutes, onTimeUntilLabel, weekdaysLabel } from "../logic";

export function HowCheckInWorks() {
  const hours = useWorkHours();
  const regular = useRegularMinutes();
  const official = hours ? `${hoursLabel(hours)}, ${weekdaysLabel(hours.weekdays)}` : null;
  const steps = [
    {
      title: "Check in any time",
      text: "Check in when you start working and out when you stop, as often as you need: each check-in starts a new session, and the time between sessions is not counted. The attendance day changes at 12:00 noon, so a check-in at 2:10 AM still counts for the evening before.",
    },
    {
      title: "Official hours decide late and absent",
      text: `${official ? `The official hours are ${official}. ` : ""}Your first check-in of a working day ${hours ? `by ${onTimeUntilLabel(hours)} ` : ""}is on time, later is late; checking in early is on time. A working day with no check-in is absent once the day ends at noon.`,
    },
    {
      title: "Regular and additional hours",
      text: `The first ${hoursMinutes(regular)} of a day are regular hours; anything above is additional, shown for information only (no extra pay). The same rule applies on weekends and holidays.`,
    },
    {
      title: "Check out",
      text: "Press Check out when you stop. After 30 minutes without activity you are checked out automatically, at the time of your last activity. While you are checked in you are not signed out at 2:00 AM.",
    },
  ];
  return (
    <Card className="p-4 sm:p-5">
      <h2 className="text-[13px] font-semibold">How attendance works</h2>
      <ol className="mt-3 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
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
