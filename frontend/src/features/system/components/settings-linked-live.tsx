"use client";
/**
 * A note the Settings screen shows for the sales rules while Module 15 is not switched on. The live settings panels themselves
 * are in the settings-*-live.tsx files.
 */
import { Hourglass } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";

/* ---------------- Sales rules (live settings without Module 15) ---------------- */

export function DeferredSalesSection() {
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-4 pt-5">
        <span className="grid size-12 place-content-center rounded-2xl bg-muted text-muted-foreground">
          <Hourglass className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Available with the Sales module</p>
          <p className="text-[13px] text-muted-foreground">Available when Module 15 is switched on. Targets, deal stages, lost reasons and commission are set up there. Nothing is saved here.</p>
        </div>
      </CardContent>
    </Card>
  );
}
