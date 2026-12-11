"use client";
import * as React from "react";
import { minutesLabel } from "@/lib/format";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/input";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { StatusBadge } from "@/components/shared/chips";
import { useLookup } from "@/hooks/use-directory";
import { ROLE_LABEL } from "@/lib/auth/permissions";
import { useViewer } from "@/lib/auth/viewer";
import { DetailList } from "@/components/shared/pickers";
import { TimeField } from "@/components/ui/time-field";
import { formatDate, formatTime, formatWeekdayLong, toClockValue } from "@/lib/dates";
import { useCorrections, useRequestCorrection } from "../hooks";
import { isLive } from "@/lib/api/http";
import { useWorkHours } from "../check-in-state";
import { correctionApprover, DAY_STATUS, minutesBetween, runsPastMidnight } from "../logic";
import type { AttendanceDay } from "../types";
import { CorrectionCompare, CORRECTION_STATUS } from "./corrections-panel";
import { useAttendanceToday } from "../today";

/** On a night shift (7:00 PM to 2:00 AM) the check-out, 1:30 AM, is the morning after: it may look earlier than the check-in. */
const makeSchema = (nightShift: boolean) =>
  z
    .object({
      checkIn: z.string(),
      checkOut: z.string(),
      reason: z.string().trim().min(10, "Explain what happened in at least 10 characters."),
    })
    .refine((v) => v.checkIn || v.checkOut, { message: "Enter the correct check-in or check-out time.", path: ["checkIn"] })
    .refine((v) => nightShift || !v.checkIn || !v.checkOut || v.checkIn < v.checkOut, { message: "Check-out must be after check-in.", path: ["checkOut"] });

type FormValues = z.infer<ReturnType<typeof makeSchema>>;

const toClock = (iso?: string) => (iso ? toClockValue(iso) : "");

function toIso(date: string, clock: string) {
  if (!clock) return undefined;
  const [h, m] = clock.split(":").map(Number);
  const d = new Date(`${date}T00:00:00`);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

export function DaySheet({ day, onClose }: { day: AttendanceDay | null; onClose: () => void }) {
  const viewer = useViewer();
  const lookup = useLookup();
  const corrections = useCorrections("mine");
  const request = useRequestCorrection();
  const existing = day ? corrections.data?.find((c) => c.date === day.date) : undefined;
  const today = useAttendanceToday(); // the shift's own day: at 1 AM the evening's day is still today, not past
  const isPast = day ? day.date < today : false;
  // Corrections go to the Director (decision D23; the Director's own to the CEO / Founder / Owner); the CEO / Founder / Owner has no one above.
  // Live (m7): the server routes the request when it is sent (and refuses it if nobody is above), so no guess is made here.
  const live = isLive("m7");
  const approver = viewer && !live ? correctionApprover(viewer.employee.empId, lookup.employees) : null;
  const correctable = !!day && isPast && !["holiday", "leave", "weekend", "future"].includes(day.status) && existing?.status !== "pending";
  const canCorrect = correctable && (live || !!approver);

  const hours = useWorkHours();
  const schema = React.useMemo(() => makeSchema(!!hours && runsPastMidnight(hours)), [hours]);
  const form = useForm<FormValues>({ resolver: zodResolver(schema), values: { checkIn: toClock(day?.checkIn), checkOut: toClock(day?.checkOut), reason: "" } });

  const submit = form.handleSubmit(async (v) => {
    if (!day) return;
    try {
      const sent = await request.mutateAsync({ date: day.date, checkIn: toIso(day.date, v.checkIn), checkOut: toIso(day.date, v.checkOut), reason: v.reason });
      const to = approver ?? (sent?.approverEmpId ? lookup.employees.find((e) => e.empId === sent.approverEmpId) : undefined);
      toast.success(`Correction sent to ${to?.name ?? "the Director"}`,{ description: "The original record is kept next to your request." });
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't send the correction");
    }
  });

  const gap = day ? minutesBetween(day.checkIn, day.firstLogin) : null;

  return (
    <Sheet open={!!day} onOpenChange={(o) => !o && onClose()}>
      <SheetContent size="md">
        {day && (
          <>
            <SheetHeader>
              <SheetTitle>{formatWeekdayLong(day.date)}</SheetTitle>
              <SheetDescription>{formatDate(day.date)}</SheetDescription>
            </SheetHeader>
            <SheetBody className="grid content-start gap-6">
              <div>
                <StatusBadge label={day.note && (day.status === "holiday" || day.status === "leave") ? `${DAY_STATUS[day.status].label}: ${day.note}` : DAY_STATUS[day.status].label} tone={DAY_STATUS[day.status].tone} />
              </div>
              <DetailList
                columns={2}
                items={[
                  ["Check-in", day.checkIn ? <span className="font-mono tabular">{formatTime(day.checkIn)}</span> : "—"],
                  ["Check-out", day.checkOut ? <span className="font-mono tabular">{formatTime(day.checkOut)}{day.status === "missed_checkout" ? " (closed automatically)" : ""}</span> : "—"],
                  ["Late by", day.lateMinutes ? minutesLabel(day.lateMinutes) : "—"],
                  ["First login (activity)", day.firstLogin ? <span className="font-mono tabular">{formatTime(day.firstLogin)}{gap !== null ? ` · ${gap >= 0 ? "+" : ""}${minutesLabel(gap)}` : ""}</span> : "—"],
                ]}
              />
              {existing && (
                <div className="grid gap-2 rounded-xl border border-border p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-[13px] font-semibold">Correction request</p>
                    <StatusBadge {...CORRECTION_STATUS(existing.status)} />
                  </div>
                  <CorrectionCompare c={existing} />
                  <p className="text-[12.5px] text-muted-foreground">“{existing.reason}”</p>
                  {existing.decisionNote && <p className="text-[12.5px]">Manager: “{existing.decisionNote}”</p>}
                </div>
              )}
              {canCorrect ? (
                <form id="correction-form" onSubmit={submit} className="grid gap-4">
                  <div>
                    <p className="text-[13px] font-semibold">Ask for a correction</p>
                    <p className="text-[12.5px] text-muted-foreground">
                      {approver ? `${approver.name} (${ROLE_LABEL[approver.role]})` : "The Director (for the Director's own, the person above)"} approves it. The original stays on record.
                    </p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(
                      [
                        ["checkIn", "cor-in", "Correct check-in"],
                        ["checkOut", "cor-out", "Correct check-out"],
                      ] as const
                    ).map(([name, id, label]) => (
                      <Field key={name} label={label} htmlFor={id} error={form.formState.errors[name]?.message}>
                        <Controller
                          control={form.control}
                          name={name}
                          render={({ field }) => <TimeField id={id} aria-label={label} clearable value={field.value} onChange={field.onChange} onBlur={field.onBlur} invalid={!!form.formState.errors[name]} />}
                        />
                      </Field>
                    ))}
                  </div>
                  <Field label="What happened?" htmlFor="cor-reason" required error={form.formState.errors.reason?.message}>
                    <Textarea id="cor-reason" placeholder="For example: I forgot to check out after the release call." {...form.register("reason")} />
                  </Field>
                </form>
              ) : correctable && !live && !approver ? (
                <p className="flex gap-2 rounded-lg bg-muted p-3 text-[12.5px] text-muted-foreground">
                  <Info className="mt-0.5 size-4 shrink-0" /> Corrections are approved by the Director (the Director&apos;s own by the person above). As CEO / Founder / Owner there is no one above you, so this record stays as it is.
                </p>
              ) : (
                !existing &&
                !isPast && (
                  <p className="flex gap-2 rounded-lg bg-muted p-3 text-[12.5px] text-muted-foreground">
                    <Info className="mt-0.5 size-4 shrink-0" /> Today can&apos;t be corrected yet. Use the check-in card; corrections are for past days.
                  </p>
                )
              )}
            </SheetBody>
            {canCorrect && (
              <SheetFooter>
                <Button variant="outline" onClick={onClose}>
                  Close
                </Button>
                <Button type="submit" form="correction-form" loading={request.isPending}>
                  Send to manager
                </Button>
              </SheetFooter>
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
