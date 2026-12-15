"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CalendarDays, Columns3, Gauge, LayoutList, ListTodo, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/controls";
import { PageHeader } from "@/components/layout/page-header";
import { Can } from "@/components/shared/can";
import { useDraft } from "@/hooks/use-form-draft";
import { useUrlState } from "@/hooks/use-url-state";
import { useViewer } from "@/lib/auth/viewer";
import { readDraft, readLeftOpen, writeLeftOpen } from "@/lib/drafts";
import { taskDraftKey } from "../draft";
import { AssignTaskSheet } from "./assign-task-sheet";
import { MyTasksView, TaskBoardView, TaskCalendarView, TaskListView, WorkloadView } from "./task-views";

type View = "mine" | "list" | "board" | "calendar" | "workload";

/**
 * The "Assign task" button and its sheet, with the open/closed state kept HERE and not in TasksScreen: opening the sheet
 * draws only these two, not the header, the view switch and every task row behind it. Only people who can assign get the
 * sheet (it starts the manager-only requests, such as the team workload, that others are refused).
 */
function AssignTaskLauncher() {
  const viewer = useViewer();
  const params = useSearchParams();
  const router = useRouter();
  // The task the person was writing: kept on this computer, so a slip never costs it (see lib/drafts.ts).
  const empId = viewer?.employee.empId ?? null;
  const draftKey = empId ? taskDraftKey(empId) : null;
  const draft = useDraft<unknown>(draftKey);
  // The sheet was open when the person left this screen (another screen, a reload): it opens again with the draft in it.
  const [manualOpen, setManualOpen] = React.useState(() => !!draftKey && readLeftOpen(draftKey) && !!readDraft(draftKey));
  // ?assign=1 (from the command palette, or "Assign task" on a person's profile with ?to=) opens the sheet; closing it clears both.
  const fromUrl = params.get("assign") === "1";
  const assignOpen = manualOpen || fromUrl;
  // Remember whether the sheet is open. Leaving the screen does not change it, which is what lets the sheet come back.
  React.useEffect(() => {
    if (draftKey) writeLeftOpen(draftKey, assignOpen);
  }, [draftKey, assignOpen]);
  const setAssignOpen = (open: boolean) => {
    setManualOpen(open);
    if (!open && fromUrl) {
      const p = new URLSearchParams(params.toString());
      p.delete("assign");
      p.delete("to");
      router.replace(`/tasks${p.size ? `?${p}` : ""}`, { scroll: false });
    }
  };
  return (
    <>
      <Button onClick={() => setAssignOpen(true)}>
        <Plus /> Assign task
        {draft && <span className="ml-1 rounded-full bg-primary-foreground/20 px-1.5 py-px text-[11px] font-medium">Draft</span>}
      </Button>
      <AssignTaskSheet open={assignOpen} onOpenChange={setAssignOpen} presetAssignee={params.get("to") ?? undefined} />
    </>
  );
}

export function TasksScreen() {
  const viewer = useViewer();
  const isManager = !!viewer?.can("task.view_team");
  const [view, setView] = useUrlState<View>("view", "mine");
  const [scope, setScope] = useUrlState<"mine" | "team">("scope", isManager ? "team" : "mine");
  const effectiveScope = isManager ? scope : "mine";

  return (
    <>
      <PageHeader
        title={view === "mine" ? "My tasks" : view === "workload" ? "Team workload" : "Tasks"}
        description={
          view === "mine"
            ? "Everything assigned to you, by deadline."
            : view === "workload"
              ? "Open task hours against each person's weekly capacity."
              : effectiveScope === "team"
                ? "Tasks of everyone below you in the reporting line."
                : "Your tasks."
        }
        seal="internal"
        actions={
          <Can permission="task.assign">
            <AssignTaskLauncher />
          </Can>
        }
      />

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl<View>
          value={view}
          onChange={setView}
          ariaLabel="View"
          options={[
            { value: "mine", label: <><ListTodo /> <span className="hidden sm:inline">My tasks</span></> },
            { value: "list", label: <><LayoutList /> <span className="hidden sm:inline">List</span></> },
            { value: "board", label: <><Columns3 /> <span className="hidden sm:inline">Board</span></> },
            { value: "calendar", label: <><CalendarDays /> <span className="hidden sm:inline">Calendar</span></> },
            ...(isManager ? [{ value: "workload" as const, label: <><Gauge /> <span className="hidden sm:inline">Workload</span></> }] : []),
          ]}
        />
        {isManager && view !== "mine" && view !== "workload" && (
          <SegmentedControl
            size="sm"
            value={scope}
            onChange={setScope}
            ariaLabel="Whose tasks"
            options={[
              { value: "team", label: "My team" },
              { value: "mine", label: "Mine" },
            ]}
          />
        )}
      </div>

      {view === "mine" && <MyTasksView />}
      {view === "list" && <TaskListView scope={effectiveScope} />}
      {view === "board" && <TaskBoardView scope={effectiveScope} />}
      {view === "calendar" && <TaskCalendarView scope={effectiveScope} />}
      {view === "workload" && isManager && <WorkloadView />}
    </>
  );
}
