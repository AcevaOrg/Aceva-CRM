"use client";
/** Small pieces shared by the finance sections. */
import * as React from "react";
import Link from "next/link";
import { BookOpen, BookPlus } from "lucide-react";
import type { AccountGroup, LedgerRefView, LinkedRecordType } from "@aceva/contracts";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { NotConnectedYet } from "@/components/shared/demo-only-gate";
import { RequireAccess } from "@/components/shared/can";
import { Mono } from "@/components/shared/money";
import { useCan } from "@/lib/auth/viewer";
import type { Permission } from "@/lib/auth/permissions";
import { FINANCE_LIVE } from "../api";

export const ACCOUNT_TYPE_LABEL: Record<AccountGroup, string> = { asset: "Asset", liability: "Liability", equity: "Equity", income: "Income", expense: "Expense" };

/** A finance page: hidden from people without the permission, and never filled with sample figures without the server. */
export function FinancePage({ title, permission = "finance.view", children }: { title: string; permission?: Permission; children: React.ReactNode }) {
  return (
    <RequireAccess permission={permission} mode="404">
      {FINANCE_LIVE ? (
        children
      ) : (
        <>
          <PageHeader title={title} />
          <NotConnectedYet title={title} />
        </>
      )}
    </RequireAccess>
  );
}

/** Where a record stands in the general ledger: the entries it is in, or a button to make one. */
export function LedgerCell({ type, id, reference, entries, canEnter = true }: { type: LinkedRecordType; id: string; reference: string; entries: LedgerRefView[] | undefined; canEnter?: boolean }) {
  const canCreate = useCan("finance.entry_create");
  if (entries?.length) {
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {entries.map((e) => (
          <Link key={e.entryId} href={`/finance/ledger/${e.entryId}`} onClick={(ev) => ev.stopPropagation()} className="inline-flex items-center gap-1 text-[12.5px] text-primary hover:underline">
            <BookOpen className="size-3" aria-hidden />
            <Mono>{e.number}</Mono>
            {e.status !== "posted" && <span className="text-muted-foreground">({e.status === "pending_approval" ? "waiting" : e.status})</span>}
          </Link>
        ))}
      </span>
    );
  }
  if (!canCreate || !canEnter) return <span className="text-[12.5px] text-muted-foreground">Not in the ledger</span>;
  return (
    <Button asChild size="sm" variant="ghost" className="h-7 px-2 text-[12.5px]">
      <Link href={`/finance/ledger/new?from=${type}:${id}:${encodeURIComponent(reference)}`} onClick={(ev) => ev.stopPropagation()}>
        <BookPlus /> Make entry
      </Link>
    </Button>
  );
}

/** For a delete or cancel window: the ledger entries a record is linked to are not changed with it. */
export function ledgerStays(entries: LedgerRefView[] | undefined): string {
  const standing = (entries ?? []).filter((e) => e.status !== "reversed");
  if (!standing.length) return "";
  const one = standing.length === 1;
  return ` Its ledger ${one ? "entry" : "entries"} ${standing.map((e) => e.number).join(", ")} ${one ? "stays" : "stay"}: reverse or delete ${one ? "it" : "them"} there if ${one ? "it" : "they"} should no longer count.`;
}

export const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/** An amount the person typed, without thousands separators. */
export const cleanAmount = (text: string) => text.replace(/,/g, "").trim();
export const isAmount = (text: string) => /^\d{1,11}(\.\d{1,2})?$/.test(cleanAmount(text)) && Number(cleanAmount(text)) > 0;

export const PAY_METHODS = ["Cash", "Bank transfer", "Cheque", "Card", "Online"];
