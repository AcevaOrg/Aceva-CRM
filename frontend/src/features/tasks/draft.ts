/**
 * The Assign-task form as a draft (see lib/drafts.ts): which fields count as work worth keeping, and how a saved draft is
 * put back into today's form. Pure, so it is unit-tested.
 */
import { draftKey, mergeDraft } from "@/lib/drafts";

/** The form's values as the draft keeps them (the shape of the sheet's form). */
export type TaskDraftValues = {
  title: string;
  description: string;
  assignee: string;
  projectId: string;
  priority: string;
  size: string;
  estimatedHours: number;
  startDate: string;
  deadline: string;
  /** The person picked the deadline themselves, so a new size must not move it. */
  deadlineTouched: boolean;
  checklist: string;
  repeat: string;
  repeatOn: number;
  repeatUntil: string;
};

export const taskDraftKey = (empId: string) => draftKey("task-assign", empId);

/** A draft is kept only when one of these differs from the empty form: a changed priority alone is not unfinished work. */
export const TASK_DRAFT_CONTENT = ["title", "description", "assignee", "projectId", "checklist"] as const satisfies readonly (keyof TaskDraftValues)[];

const CHOICES = {
  priority: ["low", "medium", "high", "urgent"],
  size: ["XS", "S", "M", "L", "XL"],
  repeat: ["none", "week", "month"],
  repeatOn: Array.from({ length: 28 }, (_, i) => i + 1),
} as const;

/**
 * What the form starts from when a draft exists. `baseline` is today's empty form. A draft from an earlier day keeps what
 * the person wrote but gets today's dates: a start or deadline that has gone by would only be refused. An assignee who is
 * no longer below the person is dropped (the form's list would not offer them).
 */
export function restoreTaskDraft<T extends TaskDraftValues>(
  baseline: T,
  saved: unknown,
  ctx: { below: readonly string[]; today: string; nowLocal: string; suggest: (size: string) => string | null },
): T {
  const merged: TaskDraftValues = { ...mergeDraft<TaskDraftValues>(baseline, saved, CHOICES) };
  if (merged.assignee && ctx.below.length > 0 && !ctx.below.includes(merged.assignee)) merged.assignee = baseline.assignee;
  if (!(merged.estimatedHours >= 0.5 && merged.estimatedHours <= 200)) merged.estimatedHours = baseline.estimatedHours;
  if (merged.startDate < ctx.today || merged.deadline < ctx.nowLocal || !merged.startDate || !merged.deadline) {
    merged.startDate = baseline.startDate;
    merged.deadline = ctx.suggest(merged.size) ?? baseline.deadline;
    merged.deadlineTouched = false;
  }
  return merged as T;
}
