"use client";
/** The organizer changes a meeting: its time, agenda, title and place. Only what was changed is sent. */
import * as React from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { SelectOrType } from "@/components/ui/select-or-type";
import { numberProblem } from "@/components/ui/select-or-type-value";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { TimeField } from "@/components/ui/time-field";
import { ApiError } from "@/lib/api/mock";
import { useUpdateMeeting } from "../hooks";
import { meetingChanges, meetingFormValues } from "../logic";
import type { Meeting } from "../types";
import { LENGTHS, MEETING_MAX, MEETING_MIN } from "./new-meeting-sheet";

function schemaFor(meeting: Meeting) {
  return z
    .object({
      title: z.string().trim().min(3, "Give the meeting a title").max(150, "The title can be at most 150 characters"),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
      time: z.string().regex(/^\d{2}:\d{2}$/, "Choose a time"),
      duration: z
        .string()
        .min(1, "Choose how long, or type the minutes")
        .refine((d) => !numberProblem(d, MEETING_MIN, MEETING_MAX, "minutes"), `Use ${MEETING_MIN} to ${MEETING_MAX} minutes`),
      location: z.string().trim().min(2, "Where, or which video link?").max(150, "At most 150 characters"),
      agenda: z.string().trim().max(5000, "The agenda can be at most 5,000 characters"),
    })
    .refine((v) => !meetingChanges(meeting, v).start || new Date(`${v.date}T${v.time}`).getTime() > Date.now(), { path: ["time"], message: "Pick a time in the future" });
}
type Values = z.infer<ReturnType<typeof schemaFor>>;

export function EditMeetingSheet({ meeting, open, onOpenChange }: { meeting: Meeting; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent size="lg">
        <SheetHeader>
          <SheetTitle>Edit meeting</SheetTitle>
          <SheetDescription>If you move the start time, everyone invited is told and asked to reply again.</SheetDescription>
        </SheetHeader>
        {/* Mounted only while open, so the form always starts from the meeting as it is now. */}
        <EditMeetingForm meeting={meeting} onClose={() => onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  );
}

function EditMeetingForm({ meeting, onClose }: { meeting: Meeting; onClose: () => void }) {
  const update = useUpdateMeeting();
  // The values the form opened with: a later refresh of the meeting does not overwrite what is being typed.
  const [opened] = React.useState(() => meeting);
  const { register, handleSubmit, setValue, watch, formState } = useForm<Values>({
    resolver: zodResolver(schemaFor(opened)),
    defaultValues: meetingFormValues(opened),
  });
  const v = watch();
  const errors = formState.errors;

  const onSubmit = handleSubmit(async (values) => {
    const changes = meetingChanges(opened, values);
    if (!Object.keys(changes).length) return onClose();
    try {
      await update.mutateAsync({ id: opened.id, changes });
      toast.success("Meeting updated", changes.start ? { description: "Everyone invited was told the new time and asked to reply again." } : undefined);
      onClose();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't change the meeting.");
    }
  });

  return (
    <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
      <SheetBody className="grid content-start gap-4">
        <Field label="Title" htmlFor="em-title" error={errors.title?.message}>
          <Input id="em-title" placeholder="For example: Payslip layout review" {...register("title")} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <Field label="Date" htmlFor="em-date" error={errors.date?.message}>
            <Input id="em-date" type="date" {...register("date")} />
          </Field>
          <Field label="Start" htmlFor="em-time" error={errors.time?.message}>
            <TimeField id="em-time" aria-label="Start" minuteStep={15} value={v.time} onChange={(time) => setValue("time", time, { shouldValidate: formState.isSubmitted })} />
          </Field>
          <Field label="Length" htmlFor="em-dur" error={errors.duration?.message}>
            <SelectOrType
              id="em-dur"
              value={v.duration}
              onChange={(d) => setValue("duration", d, { shouldValidate: formState.isSubmitted })}
              options={LENGTHS}
              otherLabel="Other length (type it)"
              kind="number"
              unit="minutes"
              typedPlaceholder="75"
              maxLength={3}
              invalid={!!errors.duration}
            />
          </Field>
        </div>
        <Field label="Where" htmlFor="em-loc" error={errors.location?.message}>
          <Input id="em-loc" placeholder="For example: Online (Google Meet)" {...register("location")} />
        </Field>
        <Field label="Agenda" htmlFor="em-agenda" error={errors.agenda?.message} hint="One item per line works well.">
          <Textarea id="em-agenda" rows={8} placeholder={"1. …\n2. …"} {...register("agenda")} />
        </Field>
      </SheetBody>
      <SheetFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={update.isPending}>
          <Save /> Save changes
        </Button>
      </SheetFooter>
    </form>
  );
}
