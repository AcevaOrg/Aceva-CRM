import { describe, expect, it } from "vitest";
import { restoreTaskDraft, TASK_DRAFT_CONTENT, taskDraftKey, type TaskDraftValues } from "./draft";
import { isUntouched } from "@/lib/drafts";

const baseline: TaskDraftValues = {
  title: "",
  description: "",
  assignee: "",
  projectId: "",
  priority: "medium",
  size: "M",
  estimatedHours: 12,
  startDate: "2026-12-15",
  deadline: "2026-12-18T18:00",
  deadlineTouched: false,
  checklist: "",
  repeat: "none",
  repeatOn: 1,
  repeatUntil: "",
};

const ctx = {
  below: ["ACV-0004", "ACV-0009"],
  today: "2026-12-15",
  nowLocal: "2026-12-15T10:00",
  suggest: (size: string) => (size === "XL" ? null : size === "S" ? "2026-12-16T18:00" : "2026-12-18T18:00"),
};

describe("the assign-task draft", () => {
  it("is kept per person", () => {
    expect(taskDraftKey("ACV-0003")).not.toBe(taskDraftKey("ACV-0004"));
    expect(taskDraftKey("ACV-0003")).toContain("ACV-0003");
  });

  it("counts the person's own writing as work, not a changed priority or size", () => {
    expect(isUntouched({ ...baseline, priority: "urgent", size: "L" }, baseline, TASK_DRAFT_CONTENT)).toBe(true);
    for (const field of TASK_DRAFT_CONTENT) expect(isUntouched({ ...baseline, [field]: "x" }, baseline, TASK_DRAFT_CONTENT)).toBe(false);
  });

  it("puts everything the person had typed back", () => {
    const saved = { ...baseline, title: "Send the quote", description: "Use the new template", assignee: "ACV-0009", priority: "high", size: "S", estimatedHours: 4, deadline: "2026-12-17T12:00", deadlineTouched: true, checklist: "Draft\nCheck", repeat: "week", repeatOn: 3 };
    expect(restoreTaskDraft(baseline, saved, ctx)).toEqual(saved);
  });

  it("gives a draft from an earlier day today's dates, and keeps the words", () => {
    const saved = { ...baseline, title: "Send the quote", size: "S", startDate: "2026-12-10", deadline: "2026-12-12T18:00", deadlineTouched: true };
    const out = restoreTaskDraft(baseline, saved, ctx);
    expect(out.title).toBe("Send the quote");
    expect(out.startDate).toBe("2026-12-15");
    expect(out.deadline).toBe("2026-12-16T18:00"); // the suggestion for size S
    expect(out.deadlineTouched).toBe(false);
  });

  it("falls back to the form's own deadline for a size that has no suggestion (XL)", () => {
    const out = restoreTaskDraft(baseline, { ...baseline, title: "Big", size: "XL", deadline: "2026-01-01T18:00" }, ctx);
    expect(out.deadline).toBe(baseline.deadline);
  });

  it("drops an assignee who is no longer below the person, but trusts a directory that has not loaded", () => {
    expect(restoreTaskDraft(baseline, { ...baseline, title: "x", assignee: "ACV-0099" }, ctx).assignee).toBe("");
    expect(restoreTaskDraft(baseline, { ...baseline, title: "x", assignee: "ACV-0099" }, { ...ctx, below: [] }).assignee).toBe("ACV-0099");
  });

  it("ignores damaged values and never changes the starting form", () => {
    const before = JSON.stringify(baseline);
    const out = restoreTaskDraft(baseline, { title: "x", priority: "someday", size: "XXL", estimatedHours: -3, repeat: "daily", repeatOn: 99, deadlineTouched: "yes" }, ctx);
    expect(out).toEqual({ ...baseline, title: "x" });
    expect(restoreTaskDraft(baseline, { title: "x", estimatedHours: 900 }, ctx).estimatedHours).toBe(12);
    expect(restoreTaskDraft(baseline, "nonsense", ctx)).toEqual(baseline);
    expect(JSON.stringify(baseline)).toBe(before);
  });
});
