"use client";
/**
 * Home widgets from Payroll (M8) and system backups (M12).
 * Live (HOME_LIVE) each takes its slice of GET /dashboard/home. The backups card also has a demo version; the payroll card has none
 * (payroll is live only: without the server it says it is not connected).
 * The live payroll slice carries no amount at all (where the newest month stands, nothing more).
 */
import Link from "next/link";
import { DatabaseBackup, Wallet } from "lucide-react";
import { StatusBadge } from "@/components/shared/chips";
import { HOME_STEPS, homeStage, homeStageIndex, homeStageLabel } from "@/features/payroll/logic";
import { useBackupStatus } from "@/features/system/hooks";
import { live12 } from "@/features/system/live";
import { DEMO_ONLY_PARTS } from "@/lib/api/http";
import { formatDateTime, formatMonthKey, formatRelative } from "@/lib/dates";
import { cn } from "@/lib/utils";
import type { HomeDataOf } from "../home-data";
import { HOME_LIVE } from "../live";
import { cardFrame, LiveSlot } from "./live-slot";
import { Widget, WidgetEmpty, WidgetSkeleton } from "./widget";

/* ------------------------------------------------------------------ payroll */

const NO_RUNS = "No payroll months yet.";

const payrollCard = (month?: string) => ({ title: "Payroll", icon: <Wallet />, href: month ? `/payroll?month=${month}` : "/payroll", linkLabel: "Open payroll", seal: "highly" as const });

function StageBar({ index }: { index: number }) {
  return (
    <ol className="flex gap-1" aria-label="Payroll month">
      {HOME_STEPS.map((s, i) => (
        <li key={s.key} title={s.label} className={cn("h-1.5 flex-1 rounded-full", i <= index ? "bg-primary" : "bg-muted")} />
      ))}
    </ol>
  );
}

/** Where the newest payroll month stands (Open, Locked, Paid). The live card carries no amount at all; without the server it says so. */
export function PayrollStageWidget() {
  if (HOME_LIVE) return <PayrollStageLive />;
  return (
    <Widget {...payrollCard()}>
      <WidgetEmpty>Payroll is not connected to the server yet, so no sample figures are shown.</WidgetEmpty>
    </Widget>
  );
}

function PayrollStageLive() {
  return (
    <LiveSlot widgetKey="payroll_stage" frame={cardFrame(payrollCard())} emptyText={NO_RUNS}>
      {(data) => (
        <Widget {...payrollCard(data.run?.month)}>{data.run ? <LiveRun run={data.run} /> : <WidgetEmpty>{NO_RUNS}</WidgetEmpty>}</Widget>
      )}
    </LiveSlot>
  );
}

function LiveRun({ run }: { run: NonNullable<HomeDataOf<"payroll_stage">["run"]> }) {
  const stage = homeStage(run);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-[12.5px] text-muted-foreground">
            {formatMonthKey(run.month)} · {run.headcount} people
          </p>
          <p className="font-mono text-[18px] font-semibold tracking-tight">{run.number}</p>
        </div>
        <StatusBadge label={homeStageLabel(stage)} tone={stage === "paid" ? "success" : stage === "locked" ? "warning" : "primary"} />
      </div>
      <StageBar index={homeStageIndex(stage)} />
      {/* The server writes the sentence; without an action it says how things stand. */}
      <p className="text-[12px] text-muted-foreground">{run.next.action ? `Next step: ${run.next.label}` : run.next.label}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ backups */

const BACKUP_CARD = { title: "Backups", icon: <DatabaseBackup />, href: "/settings?section=backups", linkLabel: "Details" };

interface BackupLines {
  ok: boolean;
  lastBackupAt: string | null;
  dailyCopies: number;
  monthlyCopies: number;
  lastRestoreTest: { ok: boolean; at: string } | null;
  /** Live only. */
  configured?: boolean;
  offsite?: boolean;
  running?: boolean;
}

function BackupBody({ b }: { b: BackupLines }) {
  const last =
    b.configured === false
      ? { label: "Not set up", tone: "warning" as const }
      : !b.lastBackupAt
        ? { label: "No backup yet", tone: "warning" as const }
        : b.ok
          ? { label: `OK · ${formatRelative(b.lastBackupAt)}`, tone: "success" as const }
          : { label: "Failed", tone: "danger" as const };
  return (
    <div className="grid gap-2 text-[13px]">
      <p className="flex items-center justify-between">
        <span>Last nightly backup</span>
        <StatusBadge label={last.label} tone={last.tone} />
      </p>
      <p className="flex items-center justify-between text-muted-foreground">
        <span>Copies kept</span>
        <span className="tabular">{b.dailyCopies} daily · {b.monthlyCopies} monthly</span>
      </p>
      <p className="flex items-center justify-between text-muted-foreground">
        <span>Last restore test</span>
        {b.lastRestoreTest ? (
          <span className={cn("tabular", !b.lastRestoreTest.ok && "text-danger")}>
            {b.lastRestoreTest.ok ? "Passed" : "Failed"} · {formatDateTime(b.lastRestoreTest.at).split(",")[0]}
          </span>
        ) : (
          <span>Not tested yet</span>
        )}
      </p>
      {b.running && <p className="text-[12px] text-muted-foreground">A backup is running now.</p>}
      {b.offsite === false && <p className="text-[12px] text-muted-foreground">Stored on this server, not off-site.</p>}
      <Link href="/settings?section=backups" className="sr-only">
        Backups
      </Link>
    </div>
  );
}

export function BackupWidget() {
  if (HOME_LIVE) return <BackupLive />;
  // Sample figures never show once people sign in for real: without the backup server part the card says so.
  if (!DEMO_ONLY_PARTS && !live12("b")) {
    return (
      <Widget title="Backups" icon={<DatabaseBackup />}>
        <WidgetEmpty>Backup status is not connected to the server yet, so no sample figures are shown.</WidgetEmpty>
      </Widget>
    );
  }
  return <BackupDemo />;
}

function BackupLive() {
  return (
    <LiveSlot widgetKey="backup" frame={cardFrame(BACKUP_CARD)} emptyText="No backup information yet.">
      {(data) => (
        <Widget {...BACKUP_CARD}>
          <BackupBody b={data} />
        </Widget>
      )}
    </LiveSlot>
  );
}

function BackupDemo() {
  const q = useBackupStatus();
  const b = q.data;
  return (
    <Widget {...BACKUP_CARD}>
      {q.isPending ? (
        <WidgetSkeleton rows={2} />
      ) : !b ? (
        <WidgetEmpty>Backup status isn&apos;t available to you.</WidgetEmpty>
      ) : (
        // Picked field by field: the demo shows the same lines as before.
        <BackupBody b={{ ok: b.ok, lastBackupAt: b.lastBackupAt ?? null, dailyCopies: b.dailyCopies, monthlyCopies: b.monthlyCopies, lastRestoreTest: b.lastRestoreTest ?? null }} />
      )}
    </Widget>
  );
}
