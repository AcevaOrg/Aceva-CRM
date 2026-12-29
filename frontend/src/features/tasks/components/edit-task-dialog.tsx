"use client";
/**
 * The author edits a task that is still open: every field. A new size brings that size's points and fills in its hours.
 * Only what changed is sent. The dialog mounts its form only while open, so it always starts from the task as it is.
 */
import * as React from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { DateTimeField } from "@/components/ui/time-field";
import { EmployeeSelect } from "@/components/shared/pickers";
import { useLookup } from "@/hooks/use-directory";
import { ApiError } from "@/lib/api/mock";
import { descendantsOf } from "@/lib/auth/scope";
import { useViewer } from "@/lib/auth/viewer";
import { confirmationWarnings, type TaskPatch } from "../api";
import { useProjects, useSizeRules, useUpdateTask } from "../hooks";
import { isTaskDate, sizeRule, TASK_DATE_INPUT_MAX, TASK_DATE_INPUT_MIN, TASK_DATE_RANGE_MESSAGE, TASK_DATETIME_INPUT_MAX, TASK_DATETIME_INPUT_MIN } from "../logic";
import type { Priority, Task } from "../types";
import { toDateInput, toLocalInput } from "./assign-task-sheet";
import { ConfirmWarningsDialog, SizePicker } from "./task-bits";

export function EditTaskDialog({ task, open, onOpenChange }: { task: Task; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>{open && <EditTaskForm task={task} onClose={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function EditTaskForm({ task, onClose }: { task: Task; onClose: () => void }) {
  const viewer = useViewer();
  const lookup = useLookup();
  const projects = useProjects();
  const update = useUpdateTask();
  const rules = useSizeRules();
  const below = React.useMemo(() => (viewer ? descendantsOf(viewer.employee.empId, lookup.employees) : []), [viewer, lookup.employees]);
  const [start] = React.useState(() => ({
    title: task.title,
    description: task.description,
    assignee: task.assignee,
    projectId: task.projectId ?? "",
    priority: task.priority,
    size: task.size,
    hours: String(task.estimatedHours),
    startDate: toDateInput(new Date(task.startDate)),
    deadline: toLocalInput(new Date(task.deadline)),
    steps: task.checklist.map((c) => ({ key: c.id, id: c.id as string | undefined, text: c.text })),
  }));
  const [v, setV] = React.useState(start);
  const [reason, setReason] = React.useState("");
  const [confirm, setConfirm] = React.useState<string[] | null>(null);
  const nextKey = React.useRef(0);
  const set = <K extends keyof typeof start>(key: K, value: (typeof start)[K]) => setV((old) => ({ ...old, [key]: value }));
  // A task handed in for review cannot be handed to someone else.
  const fixedAssignee = task.status === "submitted" || task.status === "under_review";

  const patch: TaskPatch = {};
  if (v.title.trim() !== start.title) patch.title = v.title.trim();
  if (v.description.trim() !== start.description) patch.description = v.description.trim();
  if (v.priority !== start.priority) patch.priority = v.priority;
  if (v.size !== start.size) patch.size = v.size;
  if (v.startDate !== start.startDate && v.startDate) patch.startDate = new Date(v.startDate).toISOString();
  if (v.deadline !== start.deadline && isTaskDate(new Date(v.deadline))) patch.deadline = new Date(v.deadline).toISOString();
  if (!task.personal) {
    if (v.assignee !== start.assignee) patch.assignee = v.assignee;
    if (v.projectId !== start.projectId) patch.projectId = v.projectId || null;
    if (v.hours !== start.hours) patch.estimatedHours = Number(v.hours);
  }
  const steps = v.steps.filter((s) => s.text.trim()).map((s) => ({ ...(s.id ? { id: s.id } : {}), text: s.text.trim() }));
  if (JSON.stringify(steps) !== JSON.stringify(start.steps.map((s) => ({ id: s.id, text: s.text })))) patch.checklist = steps;

  const needsReason = !task.personal && patch.deadline !== undefined;
  const hours = Number(v.hours);
  const badSize = !task.personal && v.size === "XL";
  const badDeadline = !isTaskDate(new Date(v.deadline));
  const badHours = !task.personal && !(hours >= 0.5 && hours <= 200);
  const invalid = v.title.trim().length < 2 || badSize || badDeadline || badHours || !v.startDate || (needsReason && reason.trim().length < 3);

  const save = async (confirmWarnings: boolean) => {
    try {
      await update.mutateAsync({ id: task.id, patch: { ...patch, ...(!task.personal && reason.trim().length >= 3 ? { reason: reason.trim() } : {}) }, confirmWarnings: confirmWarnings || undefined });
    } catch (e) {
      const lines = confirmationWarnings(e);
      if (lines) setConfirm(lines);
      else toast.error(e instanceof ApiError ? e.message : "Couldn't save the task.");
      return;
    }
    setConfirm(null);
    toast.success("Task saved");
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Edit {task.personal ? "to-do" : "task"}</DialogTitle>
        <DialogDescription>Changes are logged.</DialogDescription>
      </DialogHeader>
      <div className="grid max-h-[60vh] gap-4 overflow-y-auto pr-1">
        <Field label="Title" htmlFor="e-title" required>
          <Input id="e-title" placeholder="What must be done" value={v.title} maxLength={200} onChange={(e) => set("title", e.target.value)} />
        </Field>
        <Field label="Task work" htmlFor="e-desc">
          <Textarea id="e-desc" placeholder="Describe the work: the steps, the links, what 'done' looks like" rows={4} value={v.description} onChange={(e) => set("description", e.target.value)} />
        </Field>
        {!task.personal && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Assigned to" htmlFor="e-assignee" hint={fixedAssignee ? "It is waiting for review, so the person cannot change." : undefined}>
              {fixedAssignee ? (
                <Input id="e-assignee" placeholder="Person doing the task" value={lookup.employee(task.assignee)?.name ?? task.assignee} disabled />
              ) : (
                <EmployeeSelect id="e-assignee" value={v.assignee} onChange={(id) => set("assignee", id)} filter={(e) => below.includes(e.empId)} />
              )}
            </Field>
            <Field label="Project or client" htmlFor="e-project">
              <NativeSelect id="e-project" value={v.projectId} onChange={(e) => set("projectId", e.target.value)}>
                <option value="">No project</option>
                {projects.data?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>
        )}
        <Field label="Priority">
          <SegmentedControl<Priority>
            value={v.priority}
            onChange={(p) => set("priority", p)}
            ariaLabel="Priority"
            options={[
              { value: "low", label: "Low" },
              { value: "medium", label: "Medium" },
              { value: "high", label: "High" },
              { value: "urgent", label: "Urgent" },
            ]}
            className="w-full"
          />
        </Field>
        <Field label="Size" hint={sizeRule(v.size, rules).meaning} error={badSize ? "XL tasks must be split into smaller tasks before they are assigned." : undefined}>
          <SizePicker value={v.size} onChange={(size) => setV((old) => ({ ...old, size, hours: size === start.size ? start.hours : String(sizeRule(size, rules).hours) }))} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {!task.personal && (
            <Field label="Estimated hours" htmlFor="e-hours" error={badHours ? "From 0.5 to 200 hours." : undefined}>
              <Input id="e-hours" placeholder="4" type="number" step="0.5" min="0.5" value={v.hours} onChange={(e) => set("hours", e.target.value)} />
            </Field>
          )}
          <Field label="Start date" htmlFor="e-start">
            <Input id="e-start" type="date" min={TASK_DATE_INPUT_MIN} max={TASK_DATE_INPUT_MAX} value={v.startDate} onChange={(e) => set("startDate", e.target.value)} />
          </Field>
          <Field label="Deadline" htmlFor="e-deadline" className="sm:col-span-2" error={v.deadline && badDeadline ? TASK_DATE_RANGE_MESSAGE : undefined}>
            <DateTimeField id="e-deadline" aria-label="Deadline" min={TASK_DATETIME_INPUT_MIN} max={TASK_DATETIME_INPUT_MAX} value={v.deadline} onChange={(d) => set("deadline", d)} />
          </Field>
        </div>
        {needsReason && (
          <Field label="Why the deadline changes" htmlFor="e-reason" required>
            <Textarea id="e-reason" placeholder="For example: the client asked for two more days." rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        )}
        <Field label="Checklist">
          <div className="grid gap-2">
            {v.steps.map((s, i) => (
              <div key={s.key} className="flex items-center gap-2">
                <Input aria-label={`Step ${i + 1}`} placeholder="For example: self-test" value={s.text} maxLength={300} onChange={(e) => set("steps", v.steps.map((x) => (x.key === s.key ? { ...x, text: e.target.value } : x)))} />
                <Button size="icon-sm" variant="ghost" aria-label={`Remove step ${i + 1}`} onClick={() => set("steps", v.steps.filter((x) => x.key !== s.key))}>
                  <X />
                </Button>
              </div>
            ))}
            <Button variant="outline" size="sm" className="justify-self-start" disabled={v.steps.length >= 50} onClick={() => set("steps", [...v.steps, { key: `new-${nextKey.current++}`, id: undefined, text: "" }])}>
              <Plus /> Add step
            </Button>
          </div>
        </Field>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={invalid || Object.keys(patch).length === 0} loading={update.isPending && !confirm} onClick={() => save(false)}>
          Save changes
        </Button>
      </DialogFooter>
      {confirm && <ConfirmWarningsDialog lines={confirm} confirmLabel="Save anyway" busy={update.isPending} onConfirm={() => save(true)} onCancel={() => setConfirm(null)} />}
    </>
  );
}
