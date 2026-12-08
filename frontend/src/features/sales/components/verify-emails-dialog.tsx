"use client";
import * as React from "react";
import { toast } from "sonner";
import { Coins, MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/misc";
import { ErrorState } from "@/components/shared/states";
import { useVerifyEmails, useVerifyPreview } from "../hooks";
import type { VerifyResult } from "../types";

const STOPPED: Record<NonNullable<VerifyResult["stopped"]>, string> = {
  no_credits: "It stopped early: MillionVerifier has no credits left. Ask the CTO or the Director to top it up.",
  bad_key: "It stopped early: MillionVerifier did not accept the key. Tell the CTO.",
  tool_unavailable: "It stopped early: MillionVerifier is not answering. Try the rest again later.",
};

/** Sends emails to MillionVerifier through Aceva (plan §21): 1 credit each, recently checked emails are skipped. */
export function VerifyEmailsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const preview = useVerifyPreview(open);
  const verify = useVerifyEmails();
  // The caller mounts this dialog only while it's open, so the result starts empty each time.
  const [result, setResult] = React.useState<VerifyResult | null>(null);

  const p = preview.data;
  const days = p?.recheckDays ?? 90;
  const connected = p?.connected !== false;
  const enough = p ? p.creditsLeft === null || p.creditsLeft >= p.toCheck : false;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <span className="mb-1 grid size-10 place-content-center rounded-xl bg-zone-work/12 text-zone-work">
            <MailCheck className="size-5" />
          </span>
          <DialogTitle>{result ? "Emails checked" : "Verify emails"}</DialogTitle>
          <DialogDescription>Only valid emails can go into an outreach sequence. Checks go through Aceva so we know who asked for them.</DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="grid gap-3">
            <dl className="grid grid-cols-2 gap-2 text-[13px] sm:grid-cols-3">
              {[
                ["Valid", result.valid, "text-success"],
                ["Invalid", result.invalid, "text-danger"],
                ["Disposable", result.disposable, "text-danger"],
                ["Catch-all", result.catchAll, "text-[oklch(0.6_0.14_70)]"],
                ["Unknown", result.unknown, "text-muted-foreground"],
              ].map(([k, v, c]) => (
                <div key={k as string} className="rounded-lg border border-border p-2.5">
                  <dt className="text-[11.5px] text-muted-foreground">{k}</dt>
                  <dd className={`text-xl font-semibold tabular ${c}`}>{v}</dd>
                </div>
              ))}
            </dl>
            <p className="text-[12.5px] text-muted-foreground">
              {result.skippedRecent} checked recently kept their saved result (no credit used).
              {result.creditsLeft !== null ? ` ${result.creditsLeft.toLocaleString()} credits left.` : ""}
            </p>
            <p className="text-[12.5px] text-muted-foreground">Catch-all and unknown are risky, not invalid: those leads are kept as they are. Nothing is deleted or moved because of a check.</p>
            {!!result.failed && <p className="text-[12.5px] text-muted-foreground">{result.failed} could not be checked and stay unchecked.</p>}
            {result.stopped && <p className="text-[12.5px] text-danger">{STOPPED[result.stopped]}</p>}
          </div>
        ) : preview.isError ? (
          <ErrorState error={preview.error} onRetry={() => preview.refetch()} />
        ) : !p ? (
          <Skeleton className="h-32" />
        ) : !connected ? (
          <p className="text-[13px] text-muted-foreground">MillionVerifier is not connected yet. The CTO or the Director connects it under Integrations.</p>
        ) : (
          <div className="grid gap-2 text-[13px]">
            <Row label="Emails to check" value={p.toCheck} />
            <Row label={`Checked in the last ${days} days, skipped`} value={p.skippedRecent} muted />
            {!!p.noEmail && <Row label="Leads without an email" value={p.noEmail} muted />}
            {!!p.notAllowed && <Row label="Not yours to change, or archived" value={p.notAllowed} muted />}
            <div className="my-1 h-px bg-border" />
            <Row label="Credits this will use" value={p.toCheck} icon />
            <Row label="Credits left on MillionVerifier" value={p.creditsLeft} />
            {!enough && <p className="text-[12.5px] text-danger">Not enough credits. Ask the CTO or the Director to top up MillionVerifier.</p>}
          </div>
        )}
        <DialogFooter>
          {result ? (
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                disabled={!p || !connected || !p.toCheck || !enough}
                loading={verify.isPending}
                onClick={() =>
                  verify.mutate(undefined, {
                    onSuccess: (r) => {
                      setResult(r);
                      toast.success(`${r.checked} emails checked`, { description: `${r.valid} valid, ${r.invalid} invalid.` });
                    },
                    onError: (e) => toast.error(e instanceof Error ? e.message : "Verification failed."),
                  })
                }
              >
                Check {p?.toCheck ?? ""} emails
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, value, muted, icon }: { label: string; value: number | null; muted?: boolean; icon?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span className={muted ? "text-muted-foreground" : ""}>{label}</span>
      <span className="flex items-center gap-1.5 font-mono font-semibold tabular">
        {icon && <Coins className="size-3.5 text-[oklch(0.65_0.14_75)]" />}
        {value === null ? "Not known yet" : value.toLocaleString()}
      </span>
    </div>
  );
}
