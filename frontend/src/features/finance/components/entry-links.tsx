"use client";
/**
 * The records a journal entry was made for. A link is a reference only: it moves no money. A record already in another
 * entry is linked a second time only after the person confirms it (this is how double entry of one thing is caught).
 */
import * as React from "react";
import { toast } from "sonner";
import { Link2, Plus, X } from "lucide-react";
import type { EntryLinkView, LinkedRecordType, LinkableRecordView } from "@aceva/contracts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Money, Mono } from "@/components/shared/money";
import { ListSkeleton } from "@/components/shared/states";
import { ApiError } from "@/lib/api/mock";
import { formatDate } from "@/lib/dates";
import { toNumber } from "@/lib/format";
import { financeApi } from "../api";
import { useFinanceAction, useLinkable } from "../hooks";
import { messageOf } from "./finance-bits";

export const RECORD_TYPE_LABEL: Record<LinkedRecordType, string> = { daily_record: "Daily record", invoice: "Invoice", bill: "Bill", subscription: "Subscription" };

export function EntryLinks({ entryId, links, canEdit }: { entryId: string; links: EntryLinkView[]; canEdit: boolean }) {
  const remove = useFinanceAction((linkId: string) => financeApi.removeLink(entryId, linkId));
  const [adding, setAdding] = React.useState(false);
  if (!links.length && !canEdit) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Linked records</CardTitle>
        {canEdit && (
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            <Plus /> Link
          </Button>
        )}
      </CardHeader>
      <CardContent className="grid gap-2">
        {!links.length && <p className="text-[12.5px] text-muted-foreground">Nothing is linked. Link the daily record, invoice, bill or subscription this entry is for.</p>}
        {links.map((l) => (
          <div key={l.id} className="flex items-start justify-between gap-2 rounded-lg border border-border px-3 py-2 text-[13px]">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5">
                <Link2 className="size-3.5 text-muted-foreground" aria-hidden />
                <Mono className="font-medium">{l.reference}</Mono>
                <span className="text-[11.5px] text-muted-foreground">{RECORD_TYPE_LABEL[l.type]}</span>
              </p>
              <p className="truncate text-muted-foreground">
                {l.title}
                {l.period ? ` · ${l.period}` : ""}
              </p>
            </div>
            {canEdit && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Remove the link to ${l.reference}`}
                onClick={async () => {
                  try {
                    await remove.mutateAsync(l.id);
                    toast.success("Link removed", { description: "The entry and the record stay as they are." });
                  } catch (e) {
                    toast.error(messageOf(e, "Couldn't remove the link."));
                  }
                }}
              >
                <X />
              </Button>
            )}
          </div>
        ))}
      </CardContent>
      {adding && <AddLinkDialog entryId={entryId} linked={links} onClose={() => setAdding(false)} />}
    </Card>
  );
}

function AddLinkDialog({ entryId, linked, onClose }: { entryId: string; linked: EntryLinkView[]; onClose: () => void }) {
  const [type, setType] = React.useState<LinkedRecordType>("daily_record");
  const [q, setQ] = React.useState("");
  const records = useLinkable(type, q.trim());
  const add = useFinanceAction((v: { record: LinkableRecordView; confirm?: boolean }) => financeApi.addLink(entryId, v.record.type, v.record.id, v.confirm));
  const [duplicate, setDuplicate] = React.useState<{ record: LinkableRecordView; message: string } | null>(null);
  const done = new Set(linked.map((l) => l.recordId));

  const link = async (record: LinkableRecordView, confirm?: boolean) => {
    try {
      await add.mutateAsync({ record, confirm });
      toast.success(`${record.reference} linked`);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === "already_posted" && !confirm) return setDuplicate({ record, message: e.message });
      toast.error(messageOf(e, "Couldn't link the record."));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Link a record</DialogTitle>
          <DialogDescription>A link only says what the entry is for. It changes no amounts.</DialogDescription>
        </DialogHeader>
        {duplicate ? (
          <>
            <p className="rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[13px]">{duplicate.message}</p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDuplicate(null)}>
                Back
              </Button>
              <Button loading={add.isPending} onClick={() => link(duplicate.record, true)}>
                Link it anyway
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <NativeSelect aria-label="Kind of record" className="w-44" value={type} onChange={(e) => setType(e.target.value as LinkedRecordType)}>
                {Object.entries(RECORD_TYPE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </NativeSelect>
              <Input type="search" aria-label="Search records" placeholder="Search by number or title" className="min-w-40 flex-1" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {records.isPending ? (
              <ListSkeleton rows={4} />
            ) : (
              <ul className="grid max-h-80 gap-1.5 overflow-y-auto">
                {(records.data ?? []).map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      disabled={done.has(r.id) || add.isPending}
                      onClick={() => link(r)}
                      className="flex w-full items-start justify-between gap-3 rounded-lg border border-border px-3 py-2 text-left text-[13px] hover:bg-muted disabled:opacity-50"
                    >
                      <span className="min-w-0">
                        <Mono className="font-medium">{r.reference}</Mono> <span className="text-muted-foreground">{formatDate(r.date)}</span>
                        <span className="block truncate">{r.title}</span>
                        {r.postedIn.length > 0 && <span className="block text-[11.5px] text-warning">Already in {r.postedIn.map((p) => p.number).join(", ")}</span>}
                      </span>
                      <Money value={toNumber(r.amount)} exact />
                    </button>
                  </li>
                ))}
                {!records.data?.length && <li className="px-1 py-4 text-center text-[13px] text-muted-foreground">No records found.</li>}
              </ul>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
