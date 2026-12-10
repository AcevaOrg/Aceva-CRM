"use client";
/**
 * Promise-based dialogs used by every module (spec §3.5.5, §11):
 *
 *   const stepUp = useStepUp();      if (!(await stepUp({ action: "Approve payroll" }))) return;
 *   const askReason = useReason();   const reason = await askReason({ title: "Reverse entry" });
 *   const exportData = useExport();  await exportData({ title: "Balance sheet", seal: "highly" });
 *     live exports add `fetchFile` (the server builds the file; see ExportReq), plus optional `formats`, `rowCount` and `note`.
 *     In the real system (NEXT_PUBLIC_API_MODE=live) an export without `fetchFile` cannot make a file: the dialog says so.
 *
 * <DialogsHost/> is mounted once in the AppShell.
 */
import * as React from "react";
import { create } from "zustand";
import { FileDown, Fingerprint, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { API_MODE, http, isLive } from "@/lib/api/http";
import { ApiError } from "@/lib/api/mock";
import { useViewer } from "@/lib/auth/viewer";
import { formatDateTime } from "@/lib/dates";
import type { Confidentiality } from "@/types";
import { ConfidentialSeal } from "./confidential-seal";
import { OtpInput } from "./otp-input";

interface StepUpReq {
  kind: "stepup";
  action: string;
  detail?: string;
  resolve: (ok: boolean) => void;
}
interface ReasonReq {
  kind: "reason";
  title: string;
  description?: string;
  confirmLabel?: string;
  destructive?: boolean;
  options?: string[];
  placeholder?: string;
  /** How long the reason must be, when the server asks for more than 3 characters. */
  minLength?: number;
  resolve: (reason: string | null) => void;
}
type ExportFormat = "pdf" | "xlsx" | "csv";

/** A file the SERVER built (live mode): the bytes, the name to save them under, and the watermark line the server wrote into the file. */
export interface ExportedFile {
  blob: Blob;
  fileName: string;
  watermark: string;
}

interface ExportReq {
  kind: "export";
  title: string;
  seal?: Confidentiality;
  /** Default `["pdf", "xlsx"]`. Live callers offer only what the server builds (`csv`, and `pdf` = the printable page). */
  formats?: ExportFormat[];
  /** Ask the person to confirm again first. Always on when `fetchFile` is given (every server export needs it). */
  stepUp?: boolean;
  /** How many rows the file will have (shown in the dialog). `rowCount` is the same thing under the name the newer callers use. */
  rows?: number;
  rowCount?: number;
  /** One line under the format choice, for what the person should know first (for example "Screen filters are not applied"). */
  note?: string;
  /**
   * Live mode: builds the file on the server for the chosen format. With it the dialog confirms again, calls it, saves the file (or opens
   * the printable page for `pdf`) and shows the SERVER's watermark line. Without it the demo only pretends; in the real system the
   * dialog says no file can be made, and resolves null (so the caller records nothing).
   */
  fetchFile?: (format: ExportFormat) => Promise<ExportedFile>;
  resolve: (format: ExportFormat | null) => void;
}
type Req = StepUpReq | ReasonReq | ExportReq;

const useDialogStore = create<{ req: Req | null; set: (r: Req | null) => void }>((set) => ({
  req: null,
  set: (req) => set({ req }),
}));

type Opts<T extends Req> = Omit<T, "kind" | "resolve">;

export function useStepUp() {
  const set = useDialogStore((s) => s.set);
  return React.useCallback(
    (opts: Opts<StepUpReq>) => new Promise<boolean>((resolve) => set({ kind: "stepup", ...opts, resolve })),
    [set],
  );
}

export function useReason() {
  const set = useDialogStore((s) => s.set);
  return React.useCallback(
    (opts: Opts<ReasonReq>) => new Promise<string | null>((resolve) => set({ kind: "reason", ...opts, resolve })),
    [set],
  );
}

export function useExport() {
  const set = useDialogStore((s) => s.set);
  return React.useCallback(
    (opts: Opts<ExportReq>) => new Promise<ExportFormat | null>((resolve) => set({ kind: "export", ...opts, resolve })),
    [set],
  );
}

export function DialogsHost() {
  const { req, set } = useDialogStore();
  const close = () => set(null);
  if (!req) return null;
  if (req.kind === "stepup") return <StepUpDialog req={req} close={close} />;
  if (req.kind === "reason") return <ReasonDialog req={req} close={close} />;
  return <ExportDialog req={req} close={close} />;
}

function StepUpDialog({ req, close }: { req: StepUpReq; close: () => void }) {
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Live: the SERVER checks the password (POST /auth/step-up); this screen never decides.
  const live = isLive("m2");
  // Live: the password alone, unless the server really asks this person for a code too (two-step login switched on and
  // set up). If the answer below does not arrive, the server's "code_required" shows the box.
  const [usesCode, setUsesCode] = React.useState(!live);
  React.useEffect(() => {
    if (!live) return;
    http
      .get<{ enabled: boolean }>("/auth/2fa")
      .then((status) => setUsesCode(status.enabled))
      .catch(() => undefined);
  }, [live]);
  const digits = code.replace(/\s/g, "");
  const ready = password.length > 0 && (live || digits.length === 6);

  const finish = (ok: boolean) => {
    req.resolve(ok);
    close();
  };
  const confirm = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    if (live) {
      try {
        await http.post("/auth/step-up", { password, ...(digits.length === 6 ? { code: digits } : {}) });
      } catch (e) {
        if (e instanceof ApiError && e.code === "code_required") setUsesCode(true);
        setError(e instanceof Error ? e.message : "Couldn't confirm. Try again.");
        setBusy(false);
        setCode("");
        return; // stays open: nothing is confirmed unless the server says so
      }
      toast.success("Confirmed", { description: `${req.action}. This action is logged.` });
      finish(true);
      return;
    }
    await new Promise((r) => setTimeout(r, 450));
    toast.success("Confirmed", { description: `${req.action}. This action is logged.` });
    finish(true);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && finish(false)}>
      <DialogContent size="sm">
        <DialogHeader>
          <span className="mb-1 grid size-10 place-content-center rounded-xl bg-primary/10 text-primary">
            <Fingerprint className="size-5" />
          </span>
          <DialogTitle>Confirm it&apos;s you</DialogTitle>
          <DialogDescription>
            <span className="font-medium text-foreground">{req.action}</span>
            {req.detail && <span className="block">{req.detail}</span>}
            <span className="mt-1 block">{usesCode ? "Enter your password and the 6-digit code from your authenticator app." : "Enter your password."}</span>
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            confirm();
          }}
        >
          <Field label="Password" htmlFor="stepup-pw">
            <Input id="stepup-pw" type="password" placeholder="Your current password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {usesCode && (
            <Field label="Authenticator code" hint={live ? undefined : "Demo: any 6 digits work."}>
              <OtpInput value={code} onChange={setCode} />
            </Field>
          )}
          {error && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => finish(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready} loading={busy}>
              Confirm
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ReasonDialog({ req, close }: { req: ReasonReq; close: () => void }) {
  const [choice, setChoice] = React.useState(req.options?.[0] ?? "");
  const [text, setText] = React.useState("");
  const needsText = !req.options || choice === "Other";
  const minLength = req.minLength ?? 3;
  const reason = req.options ? (choice === "Other" ? text.trim() : [choice, text.trim()].filter(Boolean).join(": ")) : text.trim();
  const finish = (r: string | null) => {
    req.resolve(r);
    close();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && finish(null)}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{req.title}</DialogTitle>
          <DialogDescription>{req.description ?? "A reason is required. It is saved with the change and in the audit log."}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.length >= minLength) finish(reason);
          }}
        >
          {req.options && (
            <Field label="Reason">
              <NativeSelect value={choice} onChange={(e) => setChoice(e.target.value)}>
                {req.options.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </NativeSelect>
            </Field>
          )}
          <Field label={req.options ? (needsText ? "Details" : "Note (optional)") : "Reason"} hint={needsText ? `At least ${minLength} characters.` : undefined}>
            <Textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={req.placeholder ?? "Write a short reason"} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => finish(null)}>
              Cancel
            </Button>
            <Button type="submit" variant={req.destructive ? "destructive" : "default"} disabled={reason.length < minLength}>
              {req.confirmLabel ?? "Confirm"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const FORMAT_LABEL: Record<ExportFormat, string> = { pdf: "PDF", xlsx: "Excel", csv: "CSV" };

/** Save a file under its name (a download). */
function saveFile(file: ExportedFile) {
  const href = URL.createObjectURL(file.blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = file.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** Open a printable page in a new tab. `opened` is false when the browser's popup blocker refused it (the address stays valid for a while). */
function openPage(file: ExportedFile): { href: string; opened: boolean } {
  const href = URL.createObjectURL(file.blob);
  const w = window.open(href, "_blank");
  if (w) w.opener = null;
  setTimeout(() => URL.revokeObjectURL(href), 10 * 60_000);
  return { href, opened: !!w };
}

function ExportDialog({ req, close }: { req: ExportReq; close: () => void }) {
  const viewer = useViewer();
  const formats = req.formats ?? ["pdf", "xlsx"];
  const [format, setFormat] = React.useState<ExportFormat>(formats[0]);
  const stepUp = useStepUp();
  const [busy, setBusy] = React.useState(false);
  const empId = viewer?.employee.empId ?? "ACV-0000";
  const watermark = `${req.seal === "highly" || req.seal === "confidential" ? "Confidential, e" : "E"}xported by ${empId} on ${formatDateTime(new Date())}`;
  const rowCount = req.rowCount ?? req.rows;
  // The real system with nothing that can build the file: never report an export that did not happen.
  const cannotMakeFile = API_MODE === "live" && !req.fetchFile;

  /** Live mode: confirm again, let the server build the file, save it (or open the printable page) and show the server's watermark line. */
  const runLive = async (fetchFile: NonNullable<ExportReq["fetchFile"]>) => {
    close();
    const ok = await stepUp({ action: `Export ${req.title}`, detail: `${FORMAT_LABEL[format]} file, watermarked and logged.` });
    if (!ok) return req.resolve(null);
    const id = toast.loading(`Preparing ${req.title}…`);
    try {
      const file = await fetchFile(format);
      const line = file.watermark ? `${file.watermark}. ` : "";
      if (format === "pdf") {
        const page = openPage(file);
        toast.success(`${req.title} exported`, {
          id,
          duration: 12_000,
          description: `${line}The printable page ${page.opened ? "is open in a new tab" : "is ready"}: use Print, then Save as PDF. The export is logged.`,
          action: page.opened ? undefined : { label: "Open the page", onClick: () => window.open(page.href, "_blank") },
        });
      } else {
        saveFile(file);
        toast.success(`${req.title} exported`, { id, duration: 12_000, description: `${line}Saved as ${file.fileName}. The export is logged.` });
      }
      req.resolve(format);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't prepare the file. Try again.", { id });
      req.resolve(null);
    }
  };

  const run = async () => {
    if (req.fetchFile) return runLive(req.fetchFile);
    if (cannotMakeFile) return;
    if (req.stepUp) {
      close();
      const ok = await stepUp({ action: `Export ${req.title}`, detail: `${FORMAT_LABEL[format]} file, watermarked and logged.` });
      if (!ok) return req.resolve(null);
      toast.success(`${req.title} exported`, { description: `${FORMAT_LABEL[format]} file prepared (demo). The export is logged.` });
      return req.resolve(format);
    }
    setBusy(true);
    await new Promise((r) => setTimeout(r, 500));
    toast.success(`${req.title} exported`, { description: `${FORMAT_LABEL[format]} file prepared (demo). The export is logged.` });
    req.resolve(format);
    close();
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) {
          req.resolve(null);
          close();
        }
      }}
    >
      <DialogContent size="sm">
        <DialogHeader>
          <span className="mb-1 grid size-10 place-content-center rounded-xl bg-primary/10 text-primary">
            <FileDown className="size-5" />
          </span>
          <DialogTitle>Export {req.title}</DialogTitle>
          <DialogDescription>
            {cannotMakeFile ? "This export is not available yet." : `${rowCount !== undefined ? `${rowCount} rows. ` : ""}Choose a format.`}
          </DialogDescription>
        </DialogHeader>
        {cannotMakeFile ? (
          <p role="status" className="rounded-xl border border-dashed border-border bg-muted/50 p-3 text-[12.5px]">
            This screen cannot make an export file yet, so nothing is saved, downloaded or logged.
          </p>
        ) : (
          <div className="grid gap-4">
            <SegmentedControl value={format} onChange={setFormat} options={formats.map((f) => ({ value: f, label: FORMAT_LABEL[f] }))} ariaLabel="Format" />
            {req.note && <p className="text-[12.5px] text-muted-foreground">{req.note}</p>}
            <div className="rounded-xl border border-dashed border-border bg-muted/50 p-3">
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Watermark on every page</p>
              {req.fetchFile ? (
                // Live: the line is written by the server (who exported, when, in Pakistan time); it is shown after you confirm, never guessed here.
                <p className="text-[12.5px] text-muted-foreground">The server writes your Emp-ID and the time into the file. You will see the exact line as soon as the file is ready.</p>
              ) : (
                <p className="font-mono text-[12px]">{watermark}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground">
              {req.seal && <ConfidentialSeal level={req.seal} compact />}
              <ScrollText className="size-3.5" /> This export is saved in activity tracking and the audit log.
            </div>
          </div>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              req.resolve(null);
              close();
            }}
          >
            {cannotMakeFile ? "Close" : "Cancel"}
          </Button>
          {!cannotMakeFile && (
            <Button onClick={run} loading={busy}>
              {req.stepUp || req.fetchFile ? "Confirm and export" : "Export"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
