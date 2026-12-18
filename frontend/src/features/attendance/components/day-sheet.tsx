"use client";
import * as React from "react";
import { minutesLabel } from "@/lib/format";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Info } from "lucide-react";
import { instantOnWorkDay } from "@aceva/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/controls";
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
import { correctionApprover, correctionBoundaryFor, DAY_STATUS, dayTypeLabel, hoursMinutes, minutesBetween, placedMinute, sessionEndText, sessionRangeLabel } from "../logic";
import type { AttendanceDay, AttendanceSession } from "../types";
import { CorrectionCompare, CORRECTION_STATUS } from "./corrections-panel";
import { useAttendanceToday, useLiveToday } from "../today";

/** The correction form's choice: one of the day's sessions (its id), or a missing session to add. */
const ADD_SESSION = "add";

/**
 * Typed times belong to the work day (it changes at noon): a time before `orderBoundary` is the morning after, so a check-out at
 * 1:30 AM comes AFTER a check-in at 7:10 PM. `orderBoundary` 0: the demo's calendar day. null: the screen does not know the day's
 * schedule (an older day), so the order is left to the server.
 */
const makeSchema = (orderBoundary: number | null, mustChoose: boolean) =>
  z
    .object({
      target: z.string(),
      checkIn: z.string(),
      checkOut: z.string(),
      reason: z.string().trim().min(10, "Explain what happened in at least 10 characters."),
    })
    .refine((v) => v.target !== "" || !mustChoose, { message: "Choose the session to fix, or add a missing one.", path: ["target"] })
    .refine((v) => v.checkIn || v.checkOut, { message: "Enter the correct check-in or check-out time.", path: ["checkIn"] })
    .refine((v) => v.target !== ADD_SESSION || (v.checkIn && v.checkOut), { message: "A missing session needs both the check-in and the check-out time.", path: ["checkOut"] })
    .refine((v) => orderBoundary === null || !v.checkIn || !v.checkOut || placedMinute(v.checkIn, orderBoundary) < placedMinute(v.checkOut, orderBoundary), {
      message: "Check-out must be after check-in.",
      path: ["checkOut"],
    });

type FormValues = z.infer<ReturnType<typeof makeSchema>>;

const toClock = (iso?: string | null) => (iso ? toClockValue(iso) : "");

/**
 * A typed time on work day `date` as an instant. Live: Pakistan time with the noon rule (only the clock time is sent; the server
 * places it with the schedule that day had). Demo: this computer's clock on the calendar day, as before.
 */
function toIso(date: string, clock: string, live: boolean) {
  if (!clock) return undefined;
  if (live) return instantOnWorkDay(date, clock).toISOString();
  const [h, m] = clock.split(":").map(Number);
  const d = new Date(`${date}T00:00:00`);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

/** One session in the day detail: in – out, its length, how it ended, and the original times when a correction changed them. */
function SessionRow({ s, n }: { s: AttendanceSession; n: number }) {
  const ended = sessionEndText(s);
  return (
    <li className="grid gap-1 rounded-lg border border-border px-3 py-2 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono tabular">
          <span className="mr-2 font-sans text-muted-foreground">{n}.</span>
          {sessionRangeLabel(s)}
        </span>
        <span className="flex items-center gap-2">
          {s.origin === "correction" && <Badge tone="outline">Added by a correction</Badge>}
          {s.minutes !== null && <span className="tabular text-muted-foreground">{hoursMinutes(s.minutes)}</span>}
        </span>
      </div>
      <p className={s.unclosed ? "text-[12px] font-medium text-danger" : s.closeReason === "idle" ? "text-[12px] text-info" : "text-[12px] text-muted-foreground"}>{ended}</p>
      {s.original && (
        <p className="text-[12px] text-muted-foreground">
          Original:{" "}
          <span className="font-mono tabular line-through decoration-muted-foreground/60">
            {s.original.checkIn ? formatTime(s.original.checkIn) : "—"} – {s.original.checkOut ? formatTime(s.original.checkOut) : "—"}
          </span>{" "}
          · corrected to <span className="font-mono tabular">{sessionRangeLabel(s)}</span>
        </p>
      )}
    </li>
  );
}

export function DaySheet({ day, onClose }: { day: AttendanceDay | null; onClose: () => void }) {
  const viewer = useViewer();
  const lookup = useLookup();
  const corrections = useCorrections("mine");
  const request = useRequestCorrection();
  const existing = day ? corrections.data?.find((c) => c.date === day.date) : undefined;
  const today = useAttendanceToday(); // the work day: until noon the evening's day is still today, not past
  const isPast = day ? day.date < today : false;
  // Corrections go to the Director (decision D23; the Director's own to the CEO / Founder / Owner); the CEO / Founder / Owner has no one above.
  // Live (m7): the server routes the request when it is sent (and refuses it if nobody is above), so no guess is made here.
  const live = isLive("m7");
  const approver = viewer && !live ? correctionApprover(viewer.employee.empId, lookup.employees) : null;
  const correctable = !!day && isPast && !["holiday", "leave", "weekend", "future"].includes(day.status) && existing?.status !== "pending";
  const canCorrect = correctable && (live || !!approver);

  const schedule = useLiveToday().data?.schedule;
  const sessions = React.useMemo(() => day?.sessions ?? [], [day]);
  // An API (or demo day) without a session list: the day is corrected as one check-in and check-out, as before.
  const hasSessionList = !!day?.sessions;
  // Live: noon, when this day is under today's schedule and that starts at or after noon; otherwise unknown here (the server places
  // and checks the times). Demo: the calendar day.
  const boundary = live && day ? correctionBoundaryFor(day.date, schedule) : null;
  const orderBoundary = live ? boundary : 0;
  const schema = React.useMemo(() => makeSchema(orderBoundary, hasSessionList && sessions.length > 1), [orderBoundary, hasSessionList, sessions.length]);
  // One session: fix it. None: add the missing one (both times). Several: the person chooses.
  const initialTarget = !hasSessionList ? "" : sessions.length === 1 ? sessions[0].id : sessions.length === 0 ? ADD_SESSION : "";
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    values: { target: initialTarget, checkIn: toClock(sessions.length === 1 ? sessions[0].checkIn : day?.checkIn), checkOut: toClock(sessions.length === 1 ? sessions[0].checkOut : day?.checkOut), reason: "" },
  });
  const target = useWatch({ control: form.control, name: "target" });

  // Choosing a session fills in its times; "add a missing session" starts empty.
  const choose = (value: string) => {
    form.setValue("target", value, { shouldValidate: form.formState.isSubmitted });
    const s = sessions.find((x) => x.id === value);
    form.setValue("checkIn", toClock(s?.checkIn));
    form.setValue("checkOut", toClock(s?.checkOut));
  };

  const submit = form.handleSubmit(async (v) => {
    if (!day) return;
    const add = hasSessionList && v.target === ADD_SESSION;
    const sessionId = hasSessionList && !add && v.target ? v.target : undefined;
    try {
      const sent = await request.mutateAsync({
        date: day.date,
        checkIn: toIso(day.date, v.checkIn, live),
        checkOut: toIso(day.date, v.checkOut, live),
        // An old one-row day (no session list) is fixed as before, without a session id.
        ...(sessionId ? { sessionId } : {}),
        ...(add ? { addSession: true } : {}),
        reason: v.reason,
      });
      const to = approver ?? (sent?.approverEmpId ? lookup.employees.find((e) => e.empId === sent.approverEmpId) : undefined);
      toast.success(`Correction sent to ${to?.name ?? "the Director"}`, { description: "The original record is kept next to your request." });
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't send the correction");
    }
  });

  const gap = day ? minutesBetween(day.checkIn, day.firstLogin) : null;
  const type = day ? dayTypeLabel(day) : null;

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
              <div className="flex flex-wrap gap-1.5">
                <StatusBadge label={day.note && (day.status === "holiday" || day.status === "leave") ? `${DAY_STATUS[day.status].label}: ${day.note}` : DAY_STATUS[day.status].label} tone={DAY_STATUS[day.status].tone} />
                {!!day.autoCheckouts && <Badge tone="info">Checked out automatically × {day.autoCheckouts}</Badge>}
              </div>
              <DetailList
                columns={2}
                items={[
                  ["First check-in", day.checkIn ? <span className="font-mono tabular">{formatTime(day.checkIn)}</span> : "—"],
                  ["Last check-out", day.checkOut ? <span className="font-mono tabular">{formatTime(day.checkOut)}{day.status === "missed_checkout" ? " (closed automatically)" : ""}</span> : "—"],
                  ["Late by", day.lateMinutes ? minutesLabel(day.lateMinutes) : "—"],
                  ["First login (activity)", day.firstLogin ? <span className="font-mono tabular">{formatTime(day.firstLogin)}{gap !== null ? ` · ${gap >= 0 ? "+" : ""}${minutesLabel(gap)}` : ""}</span> : "—"],
                ]}
              />
              {sessions.length > 0 && (
                <div className="grid gap-2">
                  <p className="text-[13px] font-semibold">Sessions</p>
                  <ol className="grid gap-1.5">
                    {sessions.map((s, i) => (
                      <SessionRow key={s.id} s={s} n={i + 1} />
                    ))}
                  </ol>
                </div>
              )}
              {day.hours && (
                <DetailList
                  columns={2}
                  items={[
                    ["Worked", <span key="w" className="tabular">{hoursMinutes(day.hours.workedMinutes)}</span>],
                    [`Regular (first ${hoursMinutes(day.hours.thresholdMinutes)})`, <span key="r" className="tabular">{hoursMinutes(day.hours.regularMinutes)}</span>],
                    ["Additional (information only)", <span key="a" className="tabular">{hoursMinutes(day.hours.additionalMinutes)}</span>],
                    ["Day type", type ?? "Working day"],
                  ]}
                />
              )}
              {existing && (
                <div className="grid gap-2 rounded-xl border border-border p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-[13px] font-semibold">Correction request</p>
                    <StatusBadge {...CORRECTION_STATUS(existing.status)} />
                  </div>
                  <CorrectionCompare c={existing} sessions={sessions} />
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
                  {hasSessionList && sessions.length === 0 && (
                    <p className="text-[12.5px] text-muted-foreground">There is no session on this day: give both times to add the missing one.</p>
                  )}
                  {sessions.length > 0 && (
                    <Field label="What to fix" htmlFor="cor-target" required error={form.formState.errors.target?.message}>
                      <NativeSelect id="cor-target" value={target} onChange={(e) => choose(e.target.value)}>
                        {sessions.length > 1 && (
                          <option value="" disabled>
                            Choose a session…
                          </option>
                        )}
                        {sessions.map((s, i) => (
                          <option key={s.id} value={s.id}>
                            Session {i + 1}: {sessionRangeLabel(s)}
                          </option>
                        ))}
                        <option value={ADD_SESSION}>Add a missing session</option>
                      </NativeSelect>
                    </Field>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(
                      [
                        ["checkIn", "cor-in", "Correct check-in"],
                        ["checkOut", "cor-out", "Correct check-out"],
                      ] as const
                    ).map(([name, id, label]) => (
                      <Field key={name} label={label} htmlFor={id} required={target === ADD_SESSION} error={form.formState.errors[name]?.message}>
                        <Controller
                          control={form.control}
                          name={name}
                          render={({ field }) => <TimeField id={id} aria-label={label} clearable value={field.value} onChange={field.onChange} onBlur={field.onBlur} invalid={!!form.formState.errors[name]} />}
                        />
                      </Field>
                    ))}
                  </div>
                  {live && (
                    <p className="flex gap-2 rounded-lg bg-muted p-3 text-[12.5px] text-muted-foreground">
                      <Info className="mt-0.5 size-4 shrink-0" />
                      {boundary !== null
                        ? `The attendance day changes at noon: times from 12:00 AM to 11:59 AM belong to the morning after ${formatDate(day.date)}, so 1:30 AM is the night of this day.`
                        : "Type the times as they were on the clock. The server places them on this day with the working hours that applied then, and checks their order."}
                    </p>
                  )}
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
