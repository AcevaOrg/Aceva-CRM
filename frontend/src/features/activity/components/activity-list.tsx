"use client";
/** A short list of activity: one line each (time, icon, what happened). Opening a line shows the rest. */
import * as React from "react";
import { ChevronDown } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ActivityRow {
  id: string;
  /** For something that happened several times, the newest time. */
  time: string;
  icon: React.ReactNode;
  /** CSS colour of the icon. */
  color: string;
  /** One sentence. It is cut to one line (two on a phone); the opened row shows all of it. */
  text: string;
  count?: number;
  /** A small mark that must be visible without opening the row, such as the sales tool it came from. */
  badge?: React.ReactNode;
  /** Shown under the full sentence when the row is opened. */
  details?: React.ReactNode;
  muted?: boolean;
}

export function ActivityList({ rows, label, first = 15 }: { rows: ActivityRow[]; label: string; first?: number }) {
  const [all, setAll] = React.useState(false);
  const shown = all ? rows : rows.slice(0, first);
  return (
    <div>
      <ol aria-label={label} className="divide-y divide-border/60">
        {shown.map((r) => (
          <li key={r.id}>
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-md py-1.5 pr-1 outline-none transition hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <span className="w-[4.25rem] shrink-0 text-right text-[12px] text-muted-foreground tabular">{r.time}</span>
                <span
                  className="grid size-6 shrink-0 place-content-center rounded-full [&_svg]:size-3.5"
                  style={{ color: r.color, background: `color-mix(in oklch, ${r.color} 12%, transparent)` }}
                  aria-hidden
                >
                  {r.icon}
                </span>
                <span className={cn("line-clamp-2 min-w-0 flex-1 break-words text-[13px] group-open:font-medium sm:line-clamp-1", r.muted && "text-muted-foreground")}>{r.text}</span>
                {r.count !== undefined && r.count > 1 && (
                  <Badge tone="primary" aria-label={`${r.count} times`}>
                    ×{r.count}
                  </Badge>
                )}
                {r.badge}
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground/70 transition group-open:rotate-180" aria-hidden />
              </summary>
              <div className="grid grid-cols-1 gap-1.5 break-words pb-2.5 pl-2 pr-1 pt-1 text-[12px] text-muted-foreground sm:pl-[7.5rem]">
                <p className="text-[12.5px] text-foreground">{r.text}</p>
                {r.details}
              </div>
            </details>
          </li>
        ))}
      </ol>
      {rows.length > first && (
        <Button variant="ghost" size="sm" className="mt-2 w-full" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      )}
    </div>
  );
}
