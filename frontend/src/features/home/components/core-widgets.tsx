"use client";
/**
 * Home widgets built on Tasks (M5) and the Approvals inbox.
 * Live (HOME_LIVE) each takes its slice of GET /dashboard/home; in the demo each reads its module's own hooks.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlarmClock, ClipboardCheck, Eye, Gauge, Inbox, ListTodo } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { DeadlineChip } from "@/components/shared/chips";
import { EmpChip } from "@/components/shared/emp-chip";
import { Money } from "@/components/shared/money";
import { WorkloadBar } from "@/components/shared/metrics";
import { useApprovals, useOversight } from "@/features/approvals/hooks";
import { APPROVAL_TYPE_LABEL, type ApprovalItem, type ApprovalType } from "@/features/approvals/types";
import { useTasks, useWorkload } from "@/features/tasks/hooks";
import { isOpen } from "@/features/tasks/logic";
import type { Task, WorkloadRow } from "@/features/tasks/types";
import { formatRelative } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { HOME_LIVE } from "../live";
import { cardFrame, LiveSlot } from "./live-slot";
import { Widget, WidgetEmpty, WidgetSkeleton } from "./widget";

/* ------------------------------------------------------------------ my tasks */

const MY_TASKS_CARD = { title: "My tasks", icon: <ListTodo />, href: "/tasks" };
const NO_MY_TASKS = "No open tasks. Nice.";

type MyTaskLine = Pick<Task, "id" | "title" | "size" | "status" | "deadline" | "isOverdue">;

/** `more` is how many open tasks are not listed. */
function MyTasksList({ items, more }: { items: MyTaskLine[]; more: number }) {
  if (!items.length) return <WidgetEmpty>{NO_MY_TASKS}</WidgetEmpty>;
  return (
    <ul className="-mx-2 grid">
      {items.map((t) => (
        <li key={t.id}>
          <Link href={`/tasks/${t.id}`} className={cn("flex items-center gap-3 rounded-lg px-2 py-2 transition hover:bg-muted", t.isOverdue && "text-danger")}>
            <span className={cn("size-1.5 shrink-0 rounded-full", t.isOverdue ? "bg-danger" : t.status === "rework" ? "bg-warning" : "bg-zone-work")} />
            <span className="min-w-0 flex-1 truncate text-[13.5px] text-foreground">{t.title}</span>
            <Badge tone="work" className="font-mono">
              {t.size}
            </Badge>
            <DeadlineChip deadline={t.deadline} />
          </Link>
        </li>
      ))}
      {more > 0 && <li className="px-2 pt-1 text-[12px] text-muted-foreground">+{more} more open</li>}
    </ul>
  );
}

export function MyTasksWidget({ limit = 5 }: { limit?: number }) {
  return HOME_LIVE ? <MyTasksLive limit={limit} /> : <MyTasksDemo limit={limit} />;
}

function MyTasksLive({ limit }: { limit: number }) {
  return (
    <LiveSlot widgetKey="my_tasks" frame={cardFrame(MY_TASKS_CARD)} emptyText={NO_MY_TASKS}>
      {(data) => {
        const items = data.items.slice(0, limit);
        return (
          <Widget {...MY_TASKS_CARD}>
            <MyTasksList items={items} more={data.open - items.length} />
          </Widget>
        );
      }}
    </LiveSlot>
  );
}

function MyTasksDemo({ limit }: { limit: number }) {
  const q = useTasks({ scope: "mine" });
  const open = (q.data ?? []).filter((t) => isOpen(t.status) && t.status !== "submitted" && t.status !== "under_review").sort((a, b) => a.deadline.localeCompare(b.deadline));
  return <Widget {...MY_TASKS_CARD}>{q.isPending ? <WidgetSkeleton /> : <MyTasksList items={open.slice(0, limit)} more={open.length - limit} />}</Widget>;
}

/* ------------------------------------------------------------------ approvals waiting for me */

const NO_APPROVALS = "Nothing is waiting for your decision.";

type ApprovalLine = Pick<ApprovalItem, "id" | "type" | "title" | "createdAt" | "requester" | "amount" | "href">;

const waiting = (createdAt: string) => `waiting ${formatRelative(createdAt).replace(" ago", "")}`;

/** Live: these are only read by the server's inbox, and each is decided on its module's own screen (the item's link). */
const DECIDED_IN_MODULE: ApprovalType[] = ["leave", "attendance_correction", "journal_entry", "payroll", "month_close"];

const approvalsCard = (title: string, total: number) => ({ title, icon: <Inbox />, href: "/approvals", linkLabel: total ? `All ${total}` : "Open inbox" });

function ApprovalsList({ items, linkFor }: { items: ApprovalLine[]; linkFor: (item: ApprovalLine) => string }) {
  if (!items.length) return <WidgetEmpty>{NO_APPROVALS}</WidgetEmpty>;
  return (
    <ul className="-mx-2 grid">
      {items.map((i) => (
        <li key={i.id}>
          <Link href={linkFor(i)} className="flex items-center gap-3 rounded-lg px-2 py-2 transition hover:bg-muted">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{i.title}</span>
              <span className="block truncate text-[11.5px] text-muted-foreground">
                {APPROVAL_TYPE_LABEL[i.type]} · {waiting(i.createdAt)}
              </span>
            </span>
            {i.amount && <Money value={i.amount} compact className="text-[12.5px]" />}
            <EmpChip empId={i.requester} size="sm" showId={false} link={false} className="hidden w-32 sm:inline-flex" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function ApprovalsWidget({ limit = 5, title = "Waiting for you" }: { limit?: number; title?: string }) {
  return HOME_LIVE ? <ApprovalsLive limit={limit} title={title} /> : <ApprovalsDemo limit={limit} title={title} />;
}

function ApprovalsLive({ limit, title }: { limit: number; title: string }) {
  return (
    <LiveSlot widgetKey="approvals" frame={cardFrame(approvalsCard(title, 0))} emptyText={NO_APPROVALS}>
      {(data) => (
        <Widget {...approvalsCard(title, data.total)}>
          <ApprovalsList items={data.items.slice(0, limit)} linkFor={(i) => (DECIDED_IN_MODULE.includes(i.type) ? i.href : "/approvals")} />
        </Widget>
      )}
    </LiveSlot>
  );
}

function ApprovalsDemo({ limit, title }: { limit: number; title: string }) {
  const q = useApprovals();
  const items = q.data?.items ?? [];
  return <Widget {...approvalsCard(title, items.length)}>{q.isPending ? <WidgetSkeleton /> : <ApprovalsList items={items.slice(0, limit)} linkFor={() => "/approvals"} />}</Widget>;
}

/* ------------------------------------------------------------------ oversight (view only) */

const NO_OVERSIGHT = "Nothing is waiting anywhere in the company.";

type OversightLine = Pick<ApprovalItem, "id" | "type" | "title" | "createdAt" | "amount" | "href" | "waitingFor">;

const oversightCard = (total: number) => ({ title: "Waiting for the Director", icon: <Eye />, href: "/approvals", linkLabel: total ? `All ${total}` : "Open" });

function OversightList({ items }: { items: OversightLine[] }) {
  if (!items.length) return <WidgetEmpty>{NO_OVERSIGHT}</WidgetEmpty>;
  return (
    <>
      <ul className="-mx-2 grid">
        {items.slice(0, 5).map((i) => (
          <li key={`${i.waitingFor}-${i.id}`}>
            <Link href={i.href} className="flex items-center gap-3 rounded-lg px-2 py-2 transition hover:bg-muted">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{i.title}</span>
                <span className="block truncate text-[11.5px] text-muted-foreground">
                  {APPROVAL_TYPE_LABEL[i.type]} · {waiting(i.createdAt)}
                </span>
              </span>
              {i.amount && <Money value={i.amount} compact className="text-[12.5px]" />}
              <EmpChip empId={i.waitingFor} size="sm" showId={false} link={false} className="hidden w-28 sm:inline-flex" />
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[12px] text-muted-foreground">View only. You see every approval; the Director makes the decision.</p>
    </>
  );
}

/** CEO / Founder / Owner: everything waiting for the Director (and others), view only. */
export function OversightWidget() {
  return HOME_LIVE ? <OversightLive /> : <OversightDemo />;
}

function OversightLive() {
  return (
    <LiveSlot widgetKey="oversight" frame={cardFrame(oversightCard(0))} emptyText={NO_OVERSIGHT}>
      {(data) => (
        <Widget {...oversightCard(data.total)}>
          <OversightList items={data.items} />
        </Widget>
      )}
    </LiveSlot>
  );
}

function OversightDemo() {
  const q = useOversight();
  const items = q.data ?? [];
  return <Widget {...oversightCard(items.length)}>{q.isPending ? <WidgetSkeleton /> : <OversightList items={items} />}</Widget>;
}

/* ------------------------------------------------------------------ review queue */

const REVIEW_CARD = { title: "Work waiting for my review", icon: <ClipboardCheck />, href: "/approvals?type=task_review" };
const NO_REVIEWS = "No submitted work to review.";

type ReviewLine = Pick<ApprovalItem, "id" | "type" | "title" | "requester" | "href">;

function ReviewList({ items }: { items: ReviewLine[] }) {
  const router = useRouter();
  if (!items.length) return <WidgetEmpty>{NO_REVIEWS}</WidgetEmpty>;
  return (
    <ul className="-mx-2 grid">
      {items.slice(0, 5).map((i) => (
        <li key={i.id}>
          <button onClick={() => router.push(i.href)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition hover:bg-muted">
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{i.title}</span>
            {/* The live queue also holds extension requests. */}
            {i.type === "extension" && <Badge tone="outline">Extension</Badge>}
            <EmpChip empId={i.requester} size="sm" showId={false} link={false} className="w-32" />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function ReviewQueueWidget() {
  return HOME_LIVE ? <ReviewQueueLive /> : <ReviewQueueDemo />;
}

function ReviewQueueLive() {
  return (
    <LiveSlot widgetKey="review_queue" frame={cardFrame(REVIEW_CARD)} emptyText={NO_REVIEWS}>
      {(data) => (
        <Widget {...REVIEW_CARD}>
          <ReviewList items={data.items} />
        </Widget>
      )}
    </LiveSlot>
  );
}

function ReviewQueueDemo() {
  const q = useApprovals();
  const reviews = (q.data?.items ?? []).filter((i) => i.type === "task_review");
  return <Widget {...REVIEW_CARD}>{q.isPending ? <WidgetSkeleton /> : <ReviewList items={reviews} />}</Widget>;
}

/* ------------------------------------------------------------------ team workload */

const WORKLOAD_CARD = { title: "Team workload", icon: <Gauge />, href: "/tasks?view=workload" };
const NO_TEAM = "Nobody reports to you yet.";

function WorkloadList({ rows }: { rows: WorkloadRow[] }) {
  if (!rows.length) return <WidgetEmpty>{NO_TEAM}</WidgetEmpty>;
  const busiest = [...rows].sort((a, b) => b.openHours / b.capacity - a.openHours / a.capacity);
  return (
    <ul className="grid gap-3">
      {busiest.slice(0, 6).map((r) => (
        <li key={r.empId} className="grid items-center gap-2 sm:grid-cols-[150px_1fr]">
          <EmpChip empId={r.empId} size="sm" showId={false} />
          <WorkloadBar hours={r.openHours} capacity={r.capacity} compact />
        </li>
      ))}
    </ul>
  );
}

export function TeamWorkloadWidget() {
  return HOME_LIVE ? <TeamWorkloadLive /> : <TeamWorkloadDemo />;
}

function TeamWorkloadLive() {
  return (
    <LiveSlot widgetKey="team_workload" frame={cardFrame(WORKLOAD_CARD)} emptyText={NO_TEAM}>
      {(data) => (
        <Widget {...WORKLOAD_CARD}>
          <WorkloadList rows={data.rows} />
        </Widget>
      )}
    </LiveSlot>
  );
}

function TeamWorkloadDemo() {
  const q = useWorkload();
  return <Widget {...WORKLOAD_CARD}>{q.isPending ? <WidgetSkeleton rows={4} /> : <WorkloadList rows={q.data ?? []} />}</Widget>;
}

/* ------------------------------------------------------------------ team overdue */

const OVERDUE_CARD = { title: "Overdue in my team", icon: <AlarmClock />, href: "/tasks?view=list" };
const NO_OVERDUE = "No overdue tasks in your team.";

type OverdueLine = Pick<Task, "id" | "title" | "assignee" | "deadline">;

function OverdueList({ items }: { items: OverdueLine[] }) {
  if (!items.length) return <WidgetEmpty>{NO_OVERDUE}</WidgetEmpty>;
  return (
    <ul className="-mx-2 grid">
      {items.slice(0, 5).map((t) => (
        <li key={t.id}>
          <Link href={`/tasks/${t.id}`} className="flex items-center gap-3 rounded-lg px-2 py-2 transition hover:bg-muted">
            <span className="min-w-0 flex-1 truncate text-[13.5px]">{t.title}</span>
            <EmpChip empId={t.assignee} size="sm" showId={false} link={false} className="hidden w-28 sm:inline-flex" />
            <DeadlineChip deadline={t.deadline} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function TeamOverdueWidget() {
  return HOME_LIVE ? <TeamOverdueLive /> : <TeamOverdueDemo />;
}

function TeamOverdueLive() {
  return (
    <LiveSlot widgetKey="team_overdue" frame={cardFrame(OVERDUE_CARD)} emptyText={NO_OVERDUE}>
      {(data) => (
        <Widget {...OVERDUE_CARD}>
          <OverdueList items={data.items} />
        </Widget>
      )}
    </LiveSlot>
  );
}

function TeamOverdueDemo() {
  const q = useTasks({ scope: "team" });
  const overdue = (q.data ?? []).filter((t) => t.isOverdue).sort((a, b) => a.deadline.localeCompare(b.deadline));
  return <Widget {...OVERDUE_CARD}>{q.isPending ? <WidgetSkeleton /> : <OverdueList items={overdue} />}</Widget>;
}
