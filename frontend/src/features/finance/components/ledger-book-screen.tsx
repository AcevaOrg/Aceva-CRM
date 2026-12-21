"use client";
/**
 * The general ledger in book form: Date | Titles & Description | Debit | Credit | Type. Each entry lists its debit titles,
 * then its credit titles (set in), then its description. Entries are typed in by hand; nothing from Daily records,
 * invoices, bills or subscriptions arrives here by itself (docs/FINANCE-MODULE.md).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen, ChevronLeft, ChevronRight, Coins, Plus, Search } from "lucide-react";
import type { EntryView } from "@aceva/contracts";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/controls";
import { Input } from "@/components/ui/input";
import { Can } from "@/components/shared/can";
import { StatusBadge } from "@/components/shared/chips";
import { Mono } from "@/components/shared/money";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { ExchangeRates } from "@/features/ledger/components/exchange-rates";
import { useAccounts } from "@/features/ledger/hooks";
import { useUrlState } from "@/hooks/use-url-state";
import { formatDate } from "@/lib/dates";
import { formatMoney, toNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useLedgerEntries } from "../hooks";
import { ACCOUNT_TYPE_LABEL, FinancePage } from "./finance-bits";

export const ENTRY_BADGE: Record<EntryView["status"], { label: string; tone: "neutral" | "warning" | "success" | "danger" | "outline" }> = {
  draft: { label: "Draft", tone: "neutral" },
  pending_approval: { label: "With the Director", tone: "warning" },
  posted: { label: "Finalized", tone: "success" },
  reversed: { label: "Reversed", tone: "outline" },
  rejected: { label: "Rejected", tone: "danger" },
};

const amount = (value: string, currency: "PKR" | "USD") => (toNumber(value) > 0 ? formatMoney({ amount: value, currency }, { exact: true }).replace(/^PKR /, "") : "");

/** Debit titles first, then credit titles, each in the order they were written. */
const bookOrder = (e: EntryView) => [...e.lines].sort((a, b) => Number(toNumber(a.debit) <= 0) - Number(toNumber(b.debit) <= 0) || a.lineNo - b.lineNo);

export function LedgerBookScreen() {
  return (
    <FinancePage title="General ledger">
      <LedgerBook />
    </FinancePage>
  );
}

function LedgerBook() {
  const [from, setFrom] = useUrlState<string>("from", "");
  const [to, setTo] = useUrlState<string>("to", "");
  const [accountId, setAccountId] = useUrlState<string>("account", "");
  const [accountType, setAccountType] = useUrlState<string>("type", "");
  const [status, setStatus] = useUrlState<string>("status", "all");
  const [search, setSearch] = React.useState("");
  const [q, setQ] = React.useState("");
  const [page, setPage] = React.useState(1);
  const accounts = useAccounts();
  const router = useRouter();

  // Search a moment after typing stops.
  React.useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);
  const filterKey = `${from}|${to}|${accountId}|${accountType}|${status}|${q}`;
  const [seenKey, setSeenKey] = React.useState(filterKey);
  if (seenKey !== filterKey) {
    setSeenKey(filterKey);
    setPage(1);
  }

  const list = useLedgerEntries({ from: from || undefined, to: to || undefined, accountId: accountId || undefined, accountType: accountType || undefined, status, q: q || undefined, page });
  const entries = list.data?.items ?? [];
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  const counted = entries.filter((e) => e.status !== "rejected");
  const totalDebit = counted.reduce((s, e) => s + e.lines.reduce((x, l) => x + toNumber(l.baseDebit), 0), 0);
  const totalCredit = counted.reduce((s, e) => s + e.lines.reduce((x, l) => x + toNumber(l.baseCredit), 0), 0);
  const filtered = !!(from || to || accountId || accountType || q || status !== "all");

  return (
    <>
      <PageHeader
        title="General ledger"
        description="Journal entries, typed in by hand. Debits and credits must be equal before an entry is finalized; a finalized entry is corrected with a reversing entry, never edited."
        seal="highly"
        actions={
          <>
            <Can permission="finance.entry_create">
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="outline">
                    <Coins /> USD rates
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>USD rates</DialogTitle>
                    <DialogDescription>What 1 USD was worth in PKR on a day. A USD entry starts from the latest saved rate.</DialogDescription>
                  </DialogHeader>
                  <ExchangeRates />
                </DialogContent>
              </Dialog>
            </Can>
            <Can permission="finance.entry_create">
              <Button asChild>
                <Link href="/finance/ledger/new">
                  <Plus /> New entry
                </Link>
              </Button>
            </Can>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-[12px] text-muted-foreground">
          From
          <Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="grid gap-1 text-[12px] text-muted-foreground">
          To
          <Input type="date" className="w-40" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </label>
        <NativeSelect aria-label="Account title" className="w-56" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          <option value="">All account titles</option>
          {(accounts.data ?? [])
            .filter((a) => !a.isHeader)
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.name}
              </option>
            ))}
        </NativeSelect>
        <NativeSelect aria-label="Account type" className="w-36" value={accountType} onChange={(e) => setAccountType(e.target.value)}>
          <option value="">All types</option>
          {Object.entries(ACCOUNT_TYPE_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect aria-label="Status" className="w-44" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All entries</option>
          <option value="draft">Drafts</option>
          <option value="pending_approval">With the Director</option>
          <option value="posted">Finalized</option>
          <option value="reversed">Reversed</option>
          <option value="rejected">Rejected</option>
        </NativeSelect>
        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input type="search" aria-label="Search titles and descriptions" placeholder="Search titles and descriptions" className="pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {filtered && (
          <Button
            variant="ghost"
            onClick={() => {
              setSearch("");
              setQ("");
              router.replace("/finance/ledger", { scroll: false });
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      {list.isPending ? (
        <ListSkeleton rows={6} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !entries.length ? (
        <EmptyState icon={<BookOpen />} title={filtered ? "No entries match" : "The ledger is empty"} description={filtered ? "Try other dates, another account or clear the filters." : "Add an entry, or make one from a daily record, invoice, bill or subscription."} />
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[44rem] border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
                <th scope="col" className="w-28 px-3 py-2.5 font-semibold">
                  Date
                </th>
                <th scope="col" className="border-l border-border px-3 py-2.5 font-semibold">
                  Titles &amp; description
                </th>
                <th scope="col" className="w-36 border-l border-border px-3 py-2.5 text-right font-semibold">
                  Debit
                </th>
                <th scope="col" className="w-36 border-l border-border px-3 py-2.5 text-right font-semibold">
                  Credit
                </th>
                <th scope="col" className="w-28 border-l border-border px-3 py-2.5 font-semibold">
                  Type
                </th>
              </tr>
            </thead>
            {entries.map((e) => (
              <EntryRows key={e.id} entry={e} onOpen={() => router.push(`/finance/ledger/${e.id}`)} />
            ))}
            <tfoot>
              <tr className="border-t-2 border-border bg-muted/50 font-semibold">
                <td className="px-3 py-2.5" />
                <td className="border-l border-border px-3 py-2.5">Total of the entries shown (PKR)</td>
                <td className="border-l border-border px-3 py-2.5 text-right font-mono tabular">{formatMoney(totalDebit, { exact: true }).replace(/^PKR /, "")}</td>
                <td className="border-l border-border px-3 py-2.5 text-right font-mono tabular">{formatMoney(totalCredit, { exact: true }).replace(/^PKR /, "")}</td>
                <td className="border-l border-border px-3 py-2.5 text-[11.5px] font-normal text-muted-foreground">{Math.abs(totalDebit - totalCredit) < 0.005 ? "Balanced" : "Includes unbalanced drafts"}</td>
              </tr>
            </tfoot>
          </table>
        </Card>
      )}

      {pages > 1 && (
        <div className="mt-3 flex items-center justify-end gap-2 text-[12.5px] text-muted-foreground">
          <span>
            Page {page} of {pages} · {list.data?.total} entries
          </span>
          <Button size="icon-sm" variant="outline" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            <ChevronLeft />
          </Button>
          <Button size="icon-sm" variant="outline" aria-label="Next page" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            <ChevronRight />
          </Button>
        </div>
      )}
    </>
  );
}

function EntryRows({ entry: e, onOpen }: { entry: EntryView; onOpen: () => void }) {
  const lines = bookOrder(e);
  const badge = ENTRY_BADGE[e.status];
  const faded = e.status === "rejected";
  return (
    <tbody className={cn("cursor-pointer border-b border-border align-top hover:bg-muted/40", faded && "opacity-60")} onClick={onOpen}>
      {lines.map((l, i) => {
        const credit = toNumber(l.debit) <= 0 && toNumber(l.credit) > 0;
        return (
          <tr key={l.id}>
            <td className="whitespace-nowrap px-3 pt-2 tabular">{i === 0 ? formatDate(e.date) : ""}</td>
            <td className={cn("border-l border-border px-3 pt-2", credit && "pl-10")}>
              <span className={cn(!credit && "font-medium")}>{l.accountName}</span>
              {l.description && <span className="block text-[11.5px] text-muted-foreground">{l.description}</span>}
              {l.partyName && <span className="block text-[11.5px] text-muted-foreground">{l.partyName}</span>}
            </td>
            <td className="border-l border-border px-3 pt-2 text-right font-mono tabular">{amount(l.debit, e.currency)}</td>
            <td className="border-l border-border px-3 pt-2 text-right font-mono tabular">{amount(l.credit, e.currency)}</td>
            <td className="border-l border-border px-3 pt-2 text-[12.5px] text-muted-foreground">{l.accountType ? ACCOUNT_TYPE_LABEL[l.accountType] : ""}</td>
          </tr>
        );
      })}
      <tr>
        <td />
        <td className="border-l border-border px-3 pb-3 pt-1.5 pl-6">
          <span className="italic text-muted-foreground">{e.description}</span>
          <span className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px] text-muted-foreground">
            <Link href={`/finance/ledger/${e.id}`} className="text-primary hover:underline" onClick={(ev) => ev.stopPropagation()}>
              <Mono>{e.number}</Mono>
            </Link>
            <StatusBadge label={badge.label} tone={badge.tone} />
            {(e.links ?? []).map((link) => (
              <span key={link.id}>
                for <Mono>{link.reference}</Mono>
                {link.period ? ` (${link.period})` : ""}
              </span>
            ))}
            {e.reversalOfNumber && <span>reverses <Mono>{e.reversalOfNumber}</Mono></span>}
          </span>
        </td>
        <td className="border-l border-border" />
        <td className="border-l border-border" />
        <td className="border-l border-border" />
      </tr>
    </tbody>
  );
}
