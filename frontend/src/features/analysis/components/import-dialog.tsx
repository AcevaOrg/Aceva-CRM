"use client";
import * as React from "react";
import { toast } from "sonner";
import { CircleAlert, CircleCheck, Download, FileSpreadsheet, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { DataTable, type Column } from "@/components/shared/data-table";
import { Mono } from "@/components/shared/money";
import { isLive } from "@/lib/api/http";
import { ApiError } from "@/lib/api/mock";
import { useCan } from "@/lib/auth/viewer";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useImportCommit, useImportPreview } from "../hooks";
import { groupMoney, IMPORT_COLUMNS, importTemplateCsv, SAMPLE_IMPORT } from "../logic";
import type { ImportRow } from "../types";

function ymdOffset(days: number, monthOffset = 0, day?: number) {
  const d = new Date();
  if (monthOffset) d.setMonth(d.getMonth() + monthOffset, day ?? 15);
  else d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * The problems of a file the server could not read at all: its `errors` list (400 or 413), else its one message. A row-by-row check is
 * not this: those come with the preview.
 */
function fileProblems(err: unknown): string[] {
  const list = err instanceof ApiError ? (err.body as { errors?: { message?: unknown }[] } | undefined)?.errors : undefined;
  const messages = Array.isArray(list) ? list.map((e) => (typeof e?.message === "string" ? e.message : "")).filter(Boolean) : [];
  if (messages.length) return messages;
  return [err instanceof Error ? err.message : "Couldn't read this file."];
}

/**
 * Import from CSV (plan §15): preview first, every error listed with its row number (unknown account, debits ≠ credits, closed month,
 * duplicates), and only good entries are saved as drafts for approval. In live mode the SERVER reads the file, checks it, and reads it
 * again when you save: nothing here is trusted. There is no Excel file: save the sheet as CSV (UTF-8) first.
 */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const live = isLive("m11");
  const preview = useImportPreview();
  const commit = useImportCommit();
  const canCreate = useCan("finance.entry_create");
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [file, setFile] = React.useState<File | null>(null);
  const [submit, setSubmit] = React.useState(false);
  const data = preview.data;
  const rows = data?.rows ?? [];

  const load = (f: File) => {
    setFile(f);
    preview.mutate(f);
  };

  const downloadTemplate = () => {
    const href = URL.createObjectURL(new Blob([importTemplateCsv(ymdOffset(0))], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = href;
    a.download = "ledger-import-template.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  };

  const columns: Column<ImportRow>[] = [
    { key: "row", header: "Row", cell: (r) => <Mono className="text-muted-foreground">{r.row}</Mono> },
    { key: "ref", header: "Entry", cell: (r) => <Mono>{r.ref}</Mono> },
    { key: "date", header: "Date", cell: (r) => r.date },
    { key: "account", header: "Account", cell: (r) => <span className="whitespace-nowrap"><Mono className="text-muted-foreground">{r.accountCode}</Mono> {r.accountName ?? ""}</span> },
    { key: "desc", header: "Description", cell: (r) => r.description, hideOnMobile: true },
    { key: "project", header: "Project", cell: (r) => (r.project ? <Mono>{r.project}</Mono> : ""), hideOnMobile: true },
    { key: "debit", header: "Debit", align: "right", cell: (r) => (r.debit ? <Mono>{safeMoney(r.debit)}</Mono> : "") },
    { key: "credit", header: "Credit", align: "right", cell: (r) => (r.credit ? <Mono>{safeMoney(r.credit)}</Mono> : "") },
    {
      key: "errors",
      header: "Check",
      cell: (r) =>
        r.ready ? (
          <Badge tone="success"><CircleCheck /> Ready</Badge>
        ) : (
          <span className="grid gap-0.5 text-[12px] text-danger">{r.errors.map((e) => <span key={e}>{e}</span>)}</span>
        ),
    },
  ];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>Import entries</DialogTitle>
          <DialogDescription>
            CSV (UTF-8) with the columns <span className="font-mono text-[12px]">{IMPORT_COLUMNS.join(", ")}</span>. Accounts and projects are given by code, amounts are in PKR. Lines with the same ref form one entry. Nothing is posted: good entries are saved as drafts and go through approval. Excel files are not read: save the sheet as CSV first.
          </DialogDescription>
        </DialogHeader>

        {preview.isError ? (
          <div className="grid gap-3">
            <div role="alert" className="grid gap-1 rounded-lg border border-danger/30 bg-danger/8 px-3 py-2.5 text-[13px]">
              <span className="flex items-center gap-2 font-medium">
                <CircleAlert className="size-4 text-danger" /> {file?.name ?? "This file"} can&apos;t be imported
              </span>
              <ul className="ml-6 list-disc text-[12.5px] text-muted-foreground">
                {fileProblems(preview.error).map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          </div>
        ) : !data && !preview.isPending ? (
          <div className="grid place-items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
            <span className="grid size-11 place-content-center rounded-2xl bg-zone-finance/12 text-zone-finance"><FileSpreadsheet className="size-5" /></span>
            <p className="text-[14px] font-medium">Choose a CSV file saved from Excel</p>
            <p className="max-w-md text-[12.5px] text-muted-foreground">Up to 5,000 rows and 2 MB. Every problem is listed before anything is saved.</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => fileRef.current?.click()}><Upload /> Choose file</Button>
              {live ? (
                <Button variant="outline" onClick={downloadTemplate}>
                  <Download /> Download the template
                </Button>
              ) : (
                <Button
                  variant="outline"
                  onClick={() => load(new File([SAMPLE_IMPORT.replace(/\{d1\}/g, ymdOffset(0)).replace(/\{d2\}/g, ymdOffset(0)).replace(/\{d3\}/g, ymdOffset(0, -1, 15))], "sample-import.csv", { type: "text/csv" }))}
                >
                  Try the sample file
                </Button>
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) load(f);
              }}
            />
          </div>
        ) : (
          <div className="grid gap-3">
            <div className={cn("flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-[13px]", data && data.errorRowCount ? "bg-warning/12" : "bg-success/10")}>
              {data && data.errorRowCount ? <CircleAlert className="size-4 text-[oklch(0.6_0.14_70)]" /> : <CircleCheck className="size-4 text-success" />}
              <span className="font-medium">{data?.fileName ?? file?.name}</span>
              {file && <span className="text-muted-foreground">{formatBytes(file.size)}</span>}
              {data && (
                <span className="text-muted-foreground">
                  {data.rowCount} rows · {data.goodRowCount} good rows in {data.goodEntryCount} of {data.entryCount} entries · {data.errorRowCount} rows need fixing
                </span>
              )}
            </div>
            <DataTable rows={data ? rows : undefined} loading={preview.isPending} columns={columns} rowKey={(r) => String(r.row)} pageSize={8} dense rowClassName={(r) => (!r.ready ? "bg-danger/5" : undefined)} />
          </div>
        )}

        {data && data.goodEntryCount > 0 && (
          <div className="flex items-center gap-2">
            <Checkbox id="import-submit" checked={submit} onCheckedChange={(v) => setSubmit(v === true)} />
            <Label htmlFor="import-submit">Also submit the saved drafts for approval</Label>
          </div>
        )}
        {data && !canCreate && <p className="text-[12.5px] text-muted-foreground">Only the finance person who prepares entries can save the drafts. You can still check a file.</p>}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {(data || preview.isError) && (
            <Button
              variant="ghost"
              onClick={() => {
                preview.reset();
                setFile(null);
                setSubmit(false);
              }}
            >
              Choose another file
            </Button>
          )}
          <Button
            disabled={!data || !data.goodEntryCount || !file || !canCreate}
            loading={commit.isPending}
            onClick={async () => {
              if (!file) return;
              try {
                const r = await commit.mutateAsync({ file, submit });
                const numbers = r.created.map((c) => c.number).join(", ");
                toast.success(`${r.created.length} draft entr${r.created.length === 1 ? "y" : "ies"} ${r.submitted ? "submitted for approval" : "created"}`, {
                  description: r.submitted ? `${numbers}. The Director approves them.` : `${numbers}. Submit them for approval from the ledger.`,
                });
                if (r.skipped.length) {
                  toast.warning(`${r.skipped.length} entr${r.skipped.length === 1 ? "y was" : "ies were"} not saved`, {
                    description: r.skipped.map((s) => `${s.ref}: ${s.errors[0] ?? "not valid any more"}`).join(" "),
                    duration: 12_000,
                  });
                }
                onClose();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Couldn't import.");
              }
            }}
          >
            Save {data?.goodRowCount ?? 0} good row{data?.goodRowCount === 1 ? "" : "s"} as drafts
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** An amount cell of the file as the preview shows it: grouped when it is a clean amount, as typed when it is not (so the person can fix it). */
function safeMoney(text: string) {
  try {
    return groupMoney(text);
  } catch {
    return text;
  }
}
