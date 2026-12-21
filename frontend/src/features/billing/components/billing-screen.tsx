"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Download, LayoutDashboard, Plus, Receipt, Settings2, UserPlus, Users, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/layout/page-header";
import { Can, RequireAccess } from "@/components/shared/can";
import { DeadlineChip } from "@/components/shared/chips";
import { DataTable, type Column } from "@/components/shared/data-table";
import { StatCard } from "@/components/shared/metrics";
import { useExport, useStepUp } from "@/components/shared/dialogs";
import { EmpChip } from "@/components/shared/emp-chip";
import { Mono, Money } from "@/components/shared/money";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { useUrlState } from "@/hooks/use-url-state";
import { toast } from "sonner";
import { isLive } from "@/lib/api/http";
import { ApiError } from "@/lib/api/mock";
import { useCan } from "@/lib/auth/viewer";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { INVOICE_STATUS, PAYMENT_METHOD, reminderSchedule } from "../logic";
import { useConfirmCustomer, useCustomerList, useCustomers, useInvoices, usePayments } from "../hooks";
import type { CustomerSummary, Invoice, InvoiceStatus, Payment } from "../types";
import { BillingOverviewPanel } from "./billing-overview";
import { BillingSettingsPanel, NewCustomerDialog } from "./billing-settings";
import { InvoiceStatusBadge, InvoiceTypeLabel } from "./bits";

type Tab = "overview" | "invoices" | "customers" | "payments" | "settings";

/** Live (m13): the real server. */
const LIVE = isLive("m13");
const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "/api/v1";

export function BillingScreen() {
  const [tab, setTab] = useUrlState<Tab>("tab", "overview");
  const exportData = useExport();
  const stepUp = useStepUp();
  const [newCustomer, setNewCustomer] = React.useState(false);
  // Live: the server asks for the password again, watermarks the file and logs the export.
  const onExport = async () => {
    if (!LIVE) return void exportData({ title: "Invoice list", seal: "confidential", formats: ["xlsx", "csv", "pdf"] });
    if (await stepUp({ action: "Export the invoice list", detail: "The file is watermarked with your Emp-ID and the export is logged." })) window.open(`${API_BASE}/billing/invoices/export`, "_blank", "noopener");
  };
  return (
    <RequireAccess permission="billing.view" mode="404">
      <PageHeader
        title="Invoices"
        description="Customer invoices: what has been paid and what is still receivable, with payments and reminders."
        seal="confidential"
        actions={
          <>
            {/* Finance data exports are for the CEO / Founder / Owner and the Director. */}
            <Can permission="finance.export">
              <Button variant="outline" onClick={onExport}>
                <Download /> Export
              </Button>
            </Can>
            <Can permission="billing.manage">
              <Button variant="outline" onClick={() => setNewCustomer(true)}>
                <UserPlus /> New client
              </Button>
              <Button asChild>
                <Link href="/billing/invoices/new">
                  <Plus /> New invoice
                </Link>
              </Button>
            </Can>
          </>
        }
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          <TabsTrigger value="overview">
            <LayoutDashboard /> Overview
          </TabsTrigger>
          <TabsTrigger value="invoices">
            <Receipt /> Invoices
          </TabsTrigger>
          <TabsTrigger value="customers">
            <Users /> Customers
          </TabsTrigger>
          <TabsTrigger value="payments">
            <Wallet /> Payments
          </TabsTrigger>
          {LIVE && (
            <TabsTrigger value="settings">
              <Settings2 /> Settings
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="overview">
          <BillingOverviewPanel />
        </TabsContent>
        <TabsContent value="invoices">
          <InvoicesTable />
        </TabsContent>
        <TabsContent value="customers">
          <CustomersTable />
        </TabsContent>
        <TabsContent value="payments">
          <PaymentsTable />
        </TabsContent>
        {LIVE && (
          <TabsContent value="settings">
            <BillingSettingsPanel />
          </TabsContent>
        )}
      </Tabs>
      {newCustomer && <NewCustomerDialog onClose={() => setNewCustomer(false)} />}
    </RequireAccess>
  );
}

type InvoiceFilter = "all" | "receivable" | InvoiceStatus;
const FILTERS: InvoiceFilter[] = ["all", "receivable", "paid", "draft", "sent", "part_paid", "overdue", "cancelled"];
const RECEIVABLE: InvoiceStatus[] = ["sent", "part_paid", "overdue"];
const matches = (i: Invoice, f: InvoiceFilter) => f === "all" || (f === "receivable" ? RECEIVABLE.includes(i.status) : i.status === f);
const filterLabel = (f: InvoiceFilter) => (f === "all" ? "All" : f === "receivable" ? "Receivable" : INVOICE_STATUS[f].label);

/** Totals in PKR (a USD invoice at its own rate). Drafts and cancelled invoices are not money owed. */
function InvoiceTotals({ invoices }: { invoices: Invoice[] }) {
  const sum = (list: Invoice[], of: (i: Invoice) => string) => list.reduce((s, i) => s + Number(of(i)) * Number(i.currency === "PKR" ? 1 : (i.exchangeRate ?? 0)), 0);
  const issued = invoices.filter((i) => i.status !== "draft" && i.status !== "cancelled");
  const open = invoices.filter((i) => RECEIVABLE.includes(i.status));
  const overdue = open.filter((i) => i.status === "overdue");
  const notDue = open.filter((i) => i.status !== "overdue");
  const drafts = invoices.filter((i) => i.status === "draft");
  const count = (n: number) => `${n} invoice${n === 1 ? "" : "s"}`;
  return (
    <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard label="Total invoiced" value={<Money value={sum(issued, (i) => i.total.amount)} />} accent="var(--zone-finance)" hint={`${count(issued.length)} issued · ${count(drafts.length)} in draft`} />
      <StatCard label="Total paid" value={<Money value={sum(issued, (i) => i.paid.amount)} />} accent="var(--success)" hint={`${count(issued.filter((i) => i.status === "paid").length)} paid in full`} />
      <StatCard label="Outstanding receivables" value={<Money value={sum(open, (i) => i.balance.amount)} />} accent="var(--warning)" hint={<>Of which overdue <Money value={sum(overdue, (i) => i.balance.amount)} /></>} />
      <StatCard label="Pending, not yet due" value={<Money value={sum(notDue, (i) => i.balance.amount)} />} accent="var(--info)" hint={count(notDue.length)} />
    </div>
  );
}

function nextReminder(inv: Invoice) {
  if (!["sent", "part_paid", "overdue"].includes(inv.status)) return undefined;
  return reminderSchedule(inv.dueDate, inv.reminders).find((r) => r.date.getTime() > Date.now());
}

function InvoicesTable() {
  const q = useInvoices();
  const customers = useCustomerList();
  const router = useRouter();
  const [status, setStatus] = useUrlState<InvoiceFilter>("status", "all");
  const name = React.useCallback((id: string) => customers.data?.find((c) => c.id === id)?.name ?? "—", [customers.data]);
  const rows = (q.data ?? []).filter((i) => matches(i, status));
  const counts = (s: InvoiceFilter) => (q.data ?? []).filter((i) => matches(i, s)).length;

  const columns: Column<Invoice>[] = [
    {
      key: "number",
      header: "Invoice",
      sortValue: (i) => i.number,
      cell: (i) => (
        <div className="grid gap-0.5">
          <Mono className="font-medium">{i.number}</Mono>
          {i.source && (
            <Badge tone="sales" className="w-fit">
              From {i.source.dealNumber}
            </Badge>
          )}
        </div>
      ),
    },
    { key: "customer", header: "Customer", sortValue: (i) => name(i.customerId), cell: (i) => <div className="grid"><span className="font-medium">{name(i.customerId)}</span><InvoiceTypeLabel invoice={i} /></div> },
    { key: "issued", header: "Issued", sortValue: (i) => i.issueDate, cell: (i) => <span className="tabular">{formatDate(i.issueDate)}</span>, hideOnMobile: true },
    {
      key: "due",
      header: "Due",
      sortValue: (i) => i.dueDate,
      cell: (i) => (["sent", "part_paid", "overdue"].includes(i.status) ? <DeadlineChip deadline={i.dueDate} /> : <span className="text-muted-foreground tabular">{formatDate(i.dueDate)}</span>),
    },
    { key: "total", header: "Total", align: "right", sortValue: (i) => Number(i.total.amount), cell: (i) => <Money value={i.total} exact /> },
    { key: "balance", header: "Balance", align: "right", sortValue: (i) => Number(i.balance.amount), cell: (i) => <Money value={i.balance} exact className={cn(Number(i.balance.amount) === 0 && "text-muted-foreground")} /> },
    { key: "status", header: "Status", sortValue: (i) => i.status, cell: (i) => <InvoiceStatusBadge status={i.status} /> },
    {
      key: "reminder",
      header: "Next reminder",
      hideOnMobile: true,
      cell: (i) => {
        const r = nextReminder(i);
        return r ? <span className="text-[12.5px] text-muted-foreground">{formatDate(r.date)} · {r.label.toLowerCase()}</span> : <span className="text-muted-foreground">—</span>;
      },
    },
  ];

  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  return (
    <>
      {q.data && <InvoiceTotals invoices={q.data} />}
    <DataTable
      rows={rows}
      loading={q.isPending}
      columns={columns}
      rowKey={(i) => i.id}
      onRowClick={(i) => router.push(`/billing/invoices/${i.id}`)}
      searchable
      searchText={(i) => `${i.number} ${name(i.customerId)} ${i.source?.dealNumber ?? ""} ${i.description ?? ""} ${i.lines.map((l) => l.description).join(" ")}`}
      searchPlaceholder="Search invoice or customer"
      initialSort={{ key: "issued", dir: "desc" }}
      rowClassName={(i) => (i.status === "overdue" ? "bg-danger/[0.04]" : undefined)}
      toolbar={
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by status">
          {FILTERS.map((s) => (
            <button
              key={s}
              onClick={() => setStatus(s)}
              aria-pressed={status === s}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-medium transition",
                status === s ? "border-primary bg-primary/10 text-foreground" : "border-border bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {filterLabel(s)}
              <span className="tabular text-[11px] text-muted-foreground">{counts(s)}</span>
            </button>
          ))}
        </div>
      }
      empty={<EmptyState compact icon={<Receipt />} title={status === "all" ? "No invoices yet" : `No ${filterLabel(status).toLowerCase()} invoices`} />}
    />
    </>
  );
}

function CustomersTable() {
  const q = useCustomers();
  const confirm = useConfirmCustomer();
  const canManage = useCan("billing.manage");
  const onConfirm = async (c: CustomerSummary) => {
    try {
      await confirm.mutateAsync(c.id);
      toast.success(`${c.name} confirmed`, { description: "Its invoices can now be issued." });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't confirm the client.");
    }
  };
  const columns: Column<CustomerSummary>[] = [
    {
      key: "name",
      header: "Customer",
      sortValue: (c) => c.name,
      cell: (c) => (
        <div className="grid gap-0.5">
          <span className="font-medium">{c.name}</span>
          <span className="text-[12px] text-muted-foreground">{c.contactName} · {c.email}</span>
          {c.needsReview && (
            <span className="flex flex-wrap items-center gap-2">
              <Badge tone="warning" className="w-fit">Needs review · from {c.createdFromDeal}</Badge>
              {canManage && (
                <Button size="sm" variant="outline" onClick={(e) => {
                    e.stopPropagation();
                    void onConfirm(c);
                  }}
                >
                  Confirm client
                </Button>
              )}
            </span>
          )}
        </div>
      ),
    },
    { key: "country", header: "Country", sortValue: (c) => c.country, cell: (c) => c.country, hideOnMobile: true },
    { key: "terms", header: "Terms", cell: (c) => <span className="tabular">{c.termsDays} days</span>, hideOnMobile: true },
    { key: "count", header: "Invoices", align: "right", sortValue: (c) => c.invoiceCount, cell: (c) => <span className="tabular">{c.invoiceCount}</span> },
    { key: "billed", header: "Total billed", align: "right", sortValue: (c) => Number(c.totalBilled.amount), cell: (c) => <Money value={c.totalBilled} /> },
    { key: "outstanding", header: "Outstanding", align: "right", sortValue: (c) => Number(c.outstanding.amount), cell: (c) => <Money value={c.outstanding} className={cn(Number(c.outstanding.amount) === 0 && "text-muted-foreground")} /> },
    { key: "last", header: "Last payment", sortValue: (c) => c.lastPaymentAt ?? "", cell: (c) => (c.lastPaymentAt ? <span className="tabular">{formatDate(c.lastPaymentAt)}</span> : <span className="text-muted-foreground">None yet</span>) },
  ];
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return (
    <DataTable
      rows={q.data}
      loading={q.isPending}
      columns={columns}
      rowKey={(c) => c.id}
      searchable
      searchText={(c) => `${c.name} ${c.contactName} ${c.email} ${c.country}`}
      searchPlaceholder="Search customers"
      initialSort={{ key: "outstanding", dir: "desc" }}
      empty={<EmptyState compact icon={<Users />} title="No customers yet" />}
    />
  );
}

function PaymentsTable() {
  const q = usePayments();
  const customers = useCustomerList();
  const invoices = useInvoices();
  const router = useRouter();
  const name = (id: string) => customers.data?.find((c) => c.id === id)?.name ?? "—";
  const number = (id: string) => invoices.data?.find((i) => i.id === id)?.number ?? "—";
  const columns: Column<Payment>[] = [
    { key: "date", header: "Date", sortValue: (p) => p.date, cell: (p) => <span className="tabular">{formatDate(p.date)}</span> },
    { key: "customer", header: "Customer", sortValue: (p) => name(p.customerId), cell: (p) => <span className="font-medium">{name(p.customerId)}</span> },
    { key: "invoice", header: "Invoice", cell: (p) => <Mono>{number(p.invoiceId)}</Mono> },
    { key: "method", header: "Method", cell: (p) => <div className="grid"><span>{PAYMENT_METHOD[p.method]}</span>{p.reference && <Mono className="text-[11.5px] text-muted-foreground">{p.reference}</Mono>}</div>, hideOnMobile: true },
    { key: "amount", header: "Amount", align: "right", sortValue: (p) => Number(p.amount.amount), cell: (p) => <Money value={p.amount} exact /> },
    { key: "ledger", header: "Ledger entry", hideOnMobile: true, cell: (p) => (p.ledgerEntryNumber ? <Mono className="text-muted-foreground">{p.ledgerEntryNumber}</Mono> : "—") },
    { key: "by", header: "Recorded by", hideOnMobile: true, cell: (p) => <EmpChip empId={p.recordedBy} size="sm" showId={false} /> },
  ];
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return (
    <DataTable
      rows={q.data}
      loading={q.isPending}
      columns={columns}
      rowKey={(p) => p.id}
      onRowClick={(p) => router.push(`/billing/invoices/${p.invoiceId}`)}
      searchable
      searchText={(p) => `${name(p.customerId)} ${number(p.invoiceId)} ${p.reference ?? ""}`}
      searchPlaceholder="Search payments"
      initialSort={{ key: "date", dir: "desc" }}
      empty={<EmptyState compact icon={<Wallet />} title="No payments recorded yet" />}
    />
  );
}
