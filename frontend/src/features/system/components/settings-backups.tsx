"use client";
/**
 * Settings -> Backups. Live (m12b): the server's status says whether backups are set up and whether the copies are off-site, and the
 * screen says so plainly. "Back up now", the automatic restore check and recording a real restore test need backup.manage (the
 * Director and the CTO); the Owner views only. While a run is going on the status is read every few seconds, then the polling stops.
 */
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CircleCheck, CircleX, ClipboardPen, DatabaseBackup, HardDrive, LoaderCircle, Lock, SearchCheck, ShieldCheck, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/misc";
import { MakerCheckerNote } from "@/components/shared/approval-relay";
import { EmpChip } from "@/components/shared/emp-chip";
import { StatCard } from "@/components/shared/metrics";
import { ErrorState } from "@/components/shared/states";
import { useViewer } from "@/lib/auth/viewer";
import { formatDate, formatDateTime, formatRelative, formatTime } from "@/lib/dates";
import { minutesLabel } from "@/lib/format";
import { canRunBackup } from "../api";
import { useBackupStatus, useRecordRestoreTest, useRunBackup, useVerifyBackup } from "../hooks";
import { oneLine } from "../live-map";
import type { BackupRun, BackupStatus, RestoreChecks, RestoreTest } from "../types";
import { NumberInput } from "./settings-kit";

/** After "Check the newest copy now" the list is read again every few seconds, for at most this long. */
const CHECK_WATCH_MS = 90_000;
const CHECK_POLL_MS = 3_000;
/** The one message that follows a run from "started" to "finished" or "failed". */
const RUN_TOAST = "backup-run";

export function BackupsSection() {
  const q = useBackupStatus();
  const run = useRunBackup();
  const verify = useVerifyBackup();
  const viewer = useViewer();
  const canRun = !!viewer && canRunBackup(viewer);
  const [recording, setRecording] = React.useState(false);

  // Follow the run that "Back up now" started (its id comes with the answer): say that it runs, then once how it ended.
  const startedId = run.data?.runId;
  const finishedId = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!startedId || finishedId.current === startedId) return;
    const mine = q.data?.recent.find((r) => r.id === startedId);
    if (!mine) return;
    if (mine.status === "running") {
      toast.info("Backup started", { id: RUN_TOAST, description: "This list updates while it runs." });
      return;
    }
    finishedId.current = startedId;
    if (mine.ok) toast.success("Backup finished", { id: RUN_TOAST, description: "An encrypted copy is stored." });
    else toast.error("The backup failed", { id: RUN_TOAST, description: "The Director and the CTO are told. See the list below." });
  }, [startedId, q.data]);

  // After asking for the automatic check, read the status until its result appears (the check runs as a job on the server).
  const [watching, setWatching] = React.useState<{ newest: string | null; until: number } | null>(null);
  const { refetch } = q;
  React.useEffect(() => {
    if (!watching) return;
    const timer = setInterval(async () => {
      const { data } = await refetch();
      if ((data?.restoreTests[0]?.at ?? null) !== watching.newest || Date.now() > watching.until) setWatching(null);
    }, CHECK_POLL_MS);
    return () => clearInterval(timer);
  }, [watching, refetch]);

  if (q.isError && !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const s = q.data;
  const configured = s.configured !== false;

  const startBackup = () => run.mutate(undefined, { onError: (e) => toast.error(e.message) });

  const startCheck = () => {
    const newest = s.restoreTests[0]?.at ?? null;
    verify.mutate(undefined, {
      onSuccess: () => {
        setWatching({ newest, until: Date.now() + CHECK_WATCH_MS });
        toast.info("Check started", { description: "Its result appears in the list of restore tests." });
      },
      onError: (e) => toast.error(e.message),
    });
  };

  return (
    <div className="grid gap-5">
      {!canRun && <MakerCheckerNote reason="View only. The Director and the CTO run backups and record restore tests." />}
      {!configured ? (
        <Warning title="Backups are not set up on this server">
          They are switched off, or the backup key or folder is missing: nothing is scheduled and no new copy is made. Setting them up is a task for the person who runs the server.
        </Warning>
      ) : (
        <OffsiteNotice status={s} />
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Last backup"
          value={s.lastBackupAt ? formatTime(s.lastBackupAt) : "None yet"}
          hint={s.lastBackupAt ? `${formatDate(s.lastBackupAt)} · ${healthWord(s)}` : "No backup has finished"}
          icon={<DatabaseBackup />}
          accent={s.ok ? "var(--success)" : "var(--danger)"}
        />
        <StatCard label="Daily copies" value={`${s.dailyCopies} / ${s.dailyKept}`} hint="Kept for 30 days" icon={<HardDrive />} accent="var(--zone-control)" />
        <StatCard label="Monthly copies" value={`${s.monthlyCopies} / ${s.monthlyKept}`} hint="Kept for 12 months" icon={<HardDrive />} accent="var(--zone-control)" />
        <StatCard
          label="Last restore test"
          value={s.lastRestoreTest ? (s.lastRestoreTest.ok ? "Passed" : "Failed") : "None yet"}
          hint={s.lastRestoreTest ? `${formatDate(s.lastRestoreTest.at)}${s.lastRestoreTest.kind === "automatic" ? " · automatic check" : ""}` : "No test is recorded"}
          icon={<ShieldCheck />}
          accent={s.lastRestoreTest ? (s.lastRestoreTest.ok ? "var(--success)" : "var(--danger)") : "var(--warning)"}
        />
      </div>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Nightly backups</CardTitle>
            <CardDescription>
              The database and the uploaded files, encrypted. Stored in: {s.location}.{" "}
              {s.nextBackupAt ? `Next run ${formatDateTime(s.nextBackupAt)}.` : "No run is scheduled."}
            </CardDescription>
          </div>
          {canRun && (
            <Button variant="outline" loading={run.isPending} disabled={!configured || !!s.running} onClick={startBackup}>
              <DatabaseBackup /> {s.running ? "Running…" : "Back up now"}
            </Button>
          )}
        </CardHeader>
        <CardContent className="grid gap-3">
          {s.running && (
            <p role="status" className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" /> A backup is running. This list is read again every few seconds.
            </p>
          )}
          {s.recent.length ? (
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border text-[13px]">
              {s.recent.map((b) => (
                <RunRow key={b.id} run={b} />
              ))}
            </ul>
          ) : (
            <p className="text-[12.5px] text-muted-foreground">No backup has run yet.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Restore tests</CardTitle>
            <CardDescription>
              Every month the server checks that the newest copy can still be read (it does not restore it into a database). A person records each real restore tried on a test server.
            </CardDescription>
          </div>
          {canRun && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" loading={verify.isPending || !!watching} disabled={!configured} onClick={startCheck}>
                <SearchCheck /> Check the newest copy now
              </Button>
              <Button variant="outline" onClick={() => setRecording(true)}>
                <ClipboardPen /> Record a restore test
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent>
          {s.restoreTests.length ? (
            <ul className="grid gap-2">
              {s.restoreTests.map((t, i) => (
                <RestoreRow key={`${t.at}-${i}`} test={t} />
              ))}
            </ul>
          ) : (
            <p className="text-[12.5px] text-muted-foreground">No restore test yet.</p>
          )}
        </CardContent>
      </Card>
      <p className="text-[12px] text-muted-foreground">
        Backup storage is billed with hosting. See{" "}
        <Link href="/billing/subscriptions" className="text-primary hover:underline">
          Subscriptions
        </Link>{" "}
        for the current plan.
      </p>
      {recording && <RecordRestoreTestDialog onClose={() => setRecording(false)} />}
    </div>
  );
}

/** What the "Last backup" card says: the server's `ok` is false for a failed run and for one that is too old. */
function healthWord(s: BackupStatus): string {
  if (s.ok) return "succeeded";
  const newestFinished = s.recent.find((r) => r.status !== "running");
  return newestFinished && !newestFinished.ok ? "failed" : "too old: no backup in time";
}

/**
 * Where the second copy stands (the server decides): nothing when the mock has no such facts; without a second server, the plain
 * warning; with one, "copied and verified", "copy failed: why" or "not off-site yet" about the newest successful backup.
 */
function OffsiteNotice({ status: s }: { status: BackupStatus }) {
  if (s.offsite === undefined) return null;
  if (s.offsite && s.offsiteCopiedAt) {
    return (
      <div role="status" className="flex items-start gap-3 rounded-xl border border-success/40 bg-success/10 p-4 text-[13px]">
        <ShieldCheck className="mt-0.5 size-5 shrink-0 text-success" />
        <div className="grid gap-0.5">
          <p className="font-semibold">Off-site: copied and verified {formatDateTime(s.offsiteCopiedAt)}</p>
          <p className="text-muted-foreground">The newest backup is also on the second server, and every file there was checked against the copy on this server.</p>
        </div>
      </div>
    );
  }
  if (s.offsite) return null;
  if (!s.offsiteConfigured) {
    return (
      <Warning title="Not off-site: the copies are stored on this server">
        If this server or its disk is lost, the copies are lost too. A second server for the off-site copy is not set up yet; that is a task for the person who runs the server.
      </Warning>
    );
  }
  if (s.offsiteError) {
    return (
      <Warning title={`Off-site copy failed: ${s.offsiteError}`}>
        The backup on this server is safe, but there is no off-site copy of the newest one. The server tries again every hour; the Director and the CTO are told.
      </Warning>
    );
  }
  return (
    <Warning title="Not off-site yet">
      The newest backup has no checked copy on the second server yet. It is sent right after each backup and tried again every hour until it works.
    </Warning>
  );
}

function Warning({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/12 p-4 text-[13px]">
      <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warning" />
      <div className="grid gap-0.5">
        <p className="font-semibold">{title}</p>
        <p className="text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}

function RunRow({ run }: { run: BackupRun }) {
  const running = run.status === "running";
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
      <span className="flex items-center gap-2">
        {running ? (
          <LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-label="Running" />
        ) : run.ok ? (
          <CircleCheck className="size-4 text-success" aria-label="Succeeded" />
        ) : (
          <CircleX className="size-4 text-danger" aria-label="Failed" />
        )}
        <span>{formatDateTime(run.at)}</span>
        <span className="text-[12px] text-muted-foreground">{formatRelative(run.at)}</span>
      </span>
      <span className="flex items-center gap-3 text-[12.5px] text-muted-foreground">
        <Badge tone={run.kind === "monthly" ? "control" : "outline"}>{run.kind === "monthly" ? "Monthly" : "Daily"}</Badge>
        {run.trigger && <span>{run.trigger === "manual" ? "Started by hand" : "Nightly"}</span>}
        {run.ok ? <span className="font-mono tabular">{run.sizeMb} MB</span> : <span>{running ? "Running" : "Failed"}</span>}
        {!running && <span>{minutesLabel(run.durationMin)}</span>}
        <Lock className="size-3.5" aria-label="Encrypted" />
      </span>
    </li>
  );
}

/** What the automatic check looked at, in words. */
function checksText(c: RestoreChecks): string {
  return [
    c.decrypted ? "Decrypted" : "Could not be decrypted",
    c.sha256 ? "checksum matches" : "checksum differs",
    c.tocEntries === null ? null : `${c.tocEntries} entries in the database list`,
    c.filesOk === undefined ? null : c.filesOk ? "files match" : "files do not match",
    c.restoredToScratch ? (c.auditChainOk ? "restored to a test database, audit chain verified" : "restored to a test database") : "not restored into a database",
  ]
    .filter(Boolean)
    .join(" · ");
}

function RestoreRow({ test }: { test: RestoreTest }) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border px-4 py-3 text-[13px]">
      <span className="flex min-w-0 items-start gap-2">
        {test.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" /> : <CircleX className="mt-0.5 size-4 shrink-0 text-danger" />}
        <span className="grid gap-0.5">
          <span className="flex flex-wrap items-center gap-2 font-medium">
            {formatDate(test.at)} · {test.ok ? "Passed" : "Needs attention"} in {minutesLabel(test.durationMin)}
            {test.kind && <Badge tone="outline">{test.kind === "automatic" ? "Automatic check" : "Recorded by a person"}</Badge>}
          </span>
          <span className="text-muted-foreground">{test.note}</span>
          {test.checks && <span className="text-[12px] text-muted-foreground">{checksText(test.checks)}</span>}
        </span>
      </span>
      {test.by === "system" ? <Badge tone="outline">System</Badge> : <EmpChip empId={test.by} size="sm" />}
    </li>
  );
}

/** A real restore tried on a test server: did it work, how long it took and what was checked. The server records who and when. */
function RecordRestoreTestDialog({ onClose }: { onClose: () => void }) {
  const record = useRecordRestoreTest();
  const [result, setResult] = React.useState<"passed" | "failed">("passed");
  const [minutes, setMinutes] = React.useState(30);
  const [note, setNote] = React.useState("");
  const text = oneLine(note);
  const valid = Number.isInteger(minutes) && minutes >= 0 && minutes <= 600 && text.length >= 3 && text.length <= 500;

  const save = () =>
    record.mutate(
      { ok: result === "passed", durationMin: minutes, note: text },
      {
        onSuccess: () => {
          toast.success("Restore test recorded", { description: "Logged in the audit trail." });
          onClose();
        },
        onError: (e) => toast.error(e.message),
      },
    );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Record a restore test</DialogTitle>
          <DialogDescription>For a real restore tried on a test server. It is recorded for the newest good copy, with your Emp-ID.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) save();
          }}
        >
          <Field label="Result">
            <SegmentedControl
              value={result}
              onChange={setResult}
              ariaLabel="Result"
              options={[
                { value: "passed", label: "Passed" },
                { value: "failed", label: "Needs attention" },
              ]}
            />
          </Field>
          <Field label="How long it took">
            <NumberInput value={minutes} onChange={setMinutes} min={0} max={600} suffix="min" label="Minutes" />
          </Field>
          <Field label="What you checked" htmlFor="restore-note" hint="3 to 500 characters.">
            <Textarea id="restore-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Restored to the test server; row counts and the trial balance matched." />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid} loading={record.isPending}>
              Record
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
