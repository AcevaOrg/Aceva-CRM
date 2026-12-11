"use client";
/**
 * KPI row for leads, directors and executives: headcount, present today, open and overdue tasks.
 * Live (HOME_LIVE) it takes its slice of GET /dashboard/home; in the demo it reads the module hooks.
 */
import { useRouter } from "next/navigation";
import { AlarmClock, ListTodo, UserCheck, Users } from "lucide-react";
import { SkeletonText } from "@/components/ui/misc";
import { CardsSkeleton } from "@/components/shared/states";
import { StatCard } from "@/components/shared/metrics";
import { useTeamToday } from "@/features/attendance/hooks";
import { useTasks } from "@/features/tasks/hooks";
import { isOpen } from "@/features/tasks/logic";
import { useLookup } from "@/hooks/use-directory";
import { descendantsOf } from "@/lib/auth/scope";
import { useViewer } from "@/lib/auth/viewer";
import type { HomeDataOf } from "../home-data";
import { HOME_LIVE } from "../live";
import { cardFrame, LiveSlot } from "./live-slot";

const SCOPE_LABEL: Record<HomeDataOf<"team_kpis">["scope"], string> = { team: "team", reporting_line: "reporting line", company: "company" };

interface TeamFigures {
  scopeLabel: string;
  people: number;
  /** "7 / 9", or a placeholder while loading. */
  present: React.ReactNode;
  late: number;
  onLeave: number;
  open: number;
  overdue: number;
  tasksPending?: boolean;
}

function TeamKpiCards({ f }: { f: TeamFigures }) {
  const router = useRouter();
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard label={`People in my ${f.scopeLabel}`} value={f.people} icon={<Users />} accent="var(--zone-work)" onClick={() => router.push("/people")} />
      <StatCard
        label="Present today"
        value={f.present}
        hint={`${f.late} late · ${f.onLeave} on leave`}
        icon={<UserCheck />}
        accent="var(--signal)"
        onClick={() => router.push("/attendance?tab=team")}
      />
      <StatCard label="Open tasks" value={f.tasksPending ? <SkeletonText className="h-6 w-12" /> : f.open} icon={<ListTodo />} accent="var(--info)" onClick={() => router.push("/tasks?view=list")} />
      <StatCard
        label="Overdue tasks"
        value={f.tasksPending ? <SkeletonText className="h-6 w-12" /> : f.overdue}
        hint={f.overdue ? "Needs attention" : "All on track"}
        icon={<AlarmClock />}
        accent={f.overdue ? "var(--danger)" : "var(--success)"}
        onClick={() => router.push("/tasks?view=list")}
      />
    </div>
  );
}

export function TeamKpiRow({ scopeLabel = "team" }: { scopeLabel?: string }) {
  return HOME_LIVE ? <TeamKpiLive /> : <TeamKpiDemo scopeLabel={scopeLabel} />;
}

/** Live: the server says whose team it counted. */
function TeamKpiLive() {
  return (
    <LiveSlot widgetKey="team_kpis" frame={cardFrame({ title: "My team", icon: <Users /> })} emptyText="No team figures yet." skeleton={<CardsSkeleton />}>
      {(data) => (
        <TeamKpiCards
          f={{
            scopeLabel: SCOPE_LABEL[data.scope],
            people: data.people,
            present: `${data.presentToday} / ${data.people}`,
            late: data.lateToday,
            onLeave: data.onLeaveToday,
            open: data.openTasks,
            overdue: data.overdueTasks,
          }}
        />
      )}
    </LiveSlot>
  );
}

function TeamKpiDemo({ scopeLabel }: { scopeLabel: string }) {
  const viewer = useViewer();
  const lookup = useLookup();
  const today = useTeamToday();
  const tasks = useTasks({ scope: "team" });
  if (!viewer) return null;
  const below = descendantsOf(viewer.employee.empId, lookup.employees).filter((id) => lookup.employee(id)?.status !== "left");
  const rows = today.data ?? [];
  const present = rows.filter((r) => r.state === "in" || r.state === "late" || r.state === "checked_out").length;
  const open = (tasks.data ?? []).filter((t) => isOpen(t.status));
  return (
    <TeamKpiCards
      f={{
        scopeLabel,
        people: below.length,
        present: today.isPending ? <SkeletonText className="h-6 w-16" /> : `${present} / ${rows.length || below.length}`,
        late: rows.filter((r) => r.state === "late").length,
        onLeave: rows.filter((r) => r.state === "leave").length,
        open: open.length,
        overdue: open.filter((t) => t.isOverdue).length,
        tasksPending: tasks.isPending,
      }}
    />
  );
}
