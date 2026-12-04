import { describe, expect, it } from "vitest";
import { isRoutine, LONG_IDLE_MINUTES, timelineRows } from "./timeline-view";
import type { ActivityAction, ActivityEvent } from "./types";

/** An instant on one day, Pakistan time. */
const at = (clock: string) => `2026-12-01T${clock}:00+05:00`;
let next = 0;
const event = (clock: string, action: ActivityAction, description: string): ActivityEvent => ({
  id: `e${++next}`,
  empId: "ACV-0007",
  at: at(clock),
  source: "aceva",
  action,
  module: "Tasks",
  description,
});

describe("what the day's timeline lists", () => {
  it("treats only screen openings and window changes as routine", () => {
    expect((["screen_view", "browser"] as const).every(isRoutine)).toBe(true);
    const work: ActivityAction[] = ["login", "logout", "login_failed", "create", "edit", "delete", "submit", "assign", "approve", "reject", "comment", "upload", "download", "export", "print", "sensitive_view", "blocked", "security", "email_sent", "reply", "bounce", "call", "email_check"];
    expect(work.filter(isRoutine)).toEqual([]);
  });

  it("keeps every record in the full list and marks the short list, newest first", () => {
    const events = [
      event("09:02", "login", "Signed in"),
      event("09:05", "screen_view", "Opened Tasks"),
      event("09:06", "browser", "In front: github.com"),
      event("09:30", "edit", "Moved a task"),
      event("09:40", "browser", "In front: github.com"),
      event("10:00", "blocked", "Tried to open Payroll (no permission)"),
    ];
    const rows = timelineRows(events);
    // The two github.com records are one row, at the newest time.
    expect(rows.map((r) => (r.kind === "event" ? r.group.event.description : "idle"))).toEqual(["Tried to open Payroll (no permission)", "In front: github.com", "Moved a task", "Opened Tasks", "Signed in"]);
    expect(rows.reduce((n, r) => n + (r.kind === "event" ? r.group.count : 0), 0)).toBe(events.length);
    expect(rows.filter((r) => r.important).map((r) => (r.kind === "event" ? r.group.event.action : "idle"))).toEqual(["blocked", "edit", "login"]);
  });

  it(`puts idle stretches in their place and lists those of ${LONG_IDLE_MINUTES} minutes or more in the short list`, () => {
    const rows = timelineRows(
      [event("09:02", "login", "Signed in"), event("15:00", "submit", "Handed in a task")],
      [
        { from: at("13:00"), to: at("13:15") },
        { from: at("11:00"), to: at("11:14") },
      ],
    );
    expect(rows.map((r) => (r.kind === "idle" ? `idle ${r.minutes} ${r.important}` : r.group.event.action))).toEqual(["submit", "idle 15 true", "idle 14 false", "login"]);
  });
});
