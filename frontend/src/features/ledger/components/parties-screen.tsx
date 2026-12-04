"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Building2, FolderKanban, Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Avatar } from "@/components/ui/misc";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Can, RequireAccess } from "@/components/shared/can";
import { DataTable, type Column } from "@/components/shared/data-table";
import { Money, Mono } from "@/components/shared/money";
import { NotesCard } from "@/components/shared/notes-card";
import { NotesField } from "@/components/shared/notes-field";
import { DetailList } from "@/components/shared/pickers";
import { EmptyState, ListSkeleton } from "@/components/shared/states";
import { useUrlState } from "@/hooks/use-url-state";
import { useCan } from "@/lib/auth/viewer";
import { formatDate } from "@/lib/dates";
import { toNumber } from "@/lib/format";
import type { Currency } from "@/types";
import { useBills, useCreateParty, useFinanceProjects, useParties, usePartyEntries, useReceivables, useUpdateParty, useUpdateProject } from "../hooks";
import type { FinanceProject, Party } from "../types";
import { EntryAmount, EntryStatusBadge, FinanceRoleNote } from "./ledger-bits";
import { QuickAddProjectDialog } from "./quick-add";

export function PartiesScreen() {
  return (
    <RequireAccess permission="finance.view" mode="404">
      <Parties />
    </RequireAccess>
  );
}

function Parties() {
  const [tab, setTab] = useUrlState<"clients" | "vendors" | "projects">("tab", "clients");
  const kind = tab === "vendors" ? "vendor" : "client";
  const q = useParties();
  const receivables = useReceivables();
  const bills = useBills();
  const [selected, setSelected] = React.useState<Party | null>(null);
  const [adding, setAdding] = React.useState(false);
  const projects = useFinanceProjects();
  const [selectedProject, setSelectedProject] = React.useState<string | null>(null);
  const [addingProject, setAddingProject] = React.useState(false);
  const list = (q.data ?? []).filter((p) => p.kind === kind);

  const openDocs = (p: Party) =>
    p.kind === "client"
      ? (receivables.data ?? []).filter((r) => r.clientId === p.id && r.status !== "paid").length
      : (bills.data ?? []).filter((b) => b.vendorId === p.id && b.status !== "paid").length;

  const columns: Column<Party>[] = [
    {
      key: "name",
      header: kind === "client" ? "Client" : "Vendor",
      cell: (p) => (
        <span className="flex items-center gap-3">
          <Avatar name={p.name} hue={(p.name.charCodeAt(0) * 37) % 360} size={30} />
          <span className="grid leading-tight">
            <span className="font-medium">{p.name}</span>
            <span className="text-[11.5px] text-muted-foreground">{p.email}</span>
          </span>
        </span>
      ),
      sortValue: (p) => p.name,
    },
    { key: "country", header: "Country", cell: (p) => p.country ?? "—", sortValue: (p) => p.country ?? "", hideOnMobile: true },
    { key: "currency", header: "Currency", cell: (p) => <Badge tone={p.currency === "USD" ? "info" : "neutral"}>{p.currency}</Badge> },
    { key: "terms", header: "Terms", cell: (p) => <span className="text-muted-foreground">{p.terms ?? "—"}</span>, hideOnMobile: true },
    { key: "open", header: kind === "client" ? "Unpaid invoices" : "Unpaid bills", align: "right", cell: (p) => openDocs(p) || "—", sortValue: (p) => openDocs(p) },
    {
      key: "balance",
      header: kind === "client" ? "They owe us" : "We owe them",
      align: "right",
      cell: (p) => <Money value={p.balance} exact className={toNumber(p.balance) > 0 ? "font-semibold" : "text-muted-foreground"} />,
      sortValue: (p) => toNumber(p.balance),
    },
  ];

  return (
    <>
      <PageHeader
        title="Clients and vendors"
        description="Who Aceva bills and who Aceva pays. Balances come from the receivable and payable accounts in the ledger."
        seal="confidential"
        actions={
          <Can permission="finance.entry_create">
            {tab === "projects" ? (
              <Button onClick={() => setAddingProject(true)}>
                <Plus /> Add project
              </Button>
            ) : (
              <Button onClick={() => setAdding(true)}>
                <Plus /> Add {kind}
              </Button>
            )}
          </Can>
        }
      />
      <FinanceRoleNote className="mb-4" prepares="adds clients, vendors and projects" />
      <Tabs value={tab} onValueChange={(v) => setTab(v as "clients" | "vendors" | "projects")}>
        <TabsList className="mb-5">
          <TabsTrigger value="clients">Clients <Badge tone="outline">{(q.data ?? []).filter((p) => p.kind === "client").length}</Badge></TabsTrigger>
          <TabsTrigger value="vendors">Vendors <Badge tone="outline">{(q.data ?? []).filter((p) => p.kind === "vendor").length}</Badge></TabsTrigger>
          <TabsTrigger value="projects">Projects <Badge tone="outline">{projects.data?.length ?? 0}</Badge></TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === "projects" ? (
        <ProjectsTable projects={projects.data ?? []} loading={projects.isPending} onOpen={(p) => setSelectedProject(p.id)} />
      ) : (
        <DataTable
          rows={list}
          loading={q.isPending}
          columns={columns}
          rowKey={(p) => p.id}
          onRowClick={setSelected}
          searchable
          searchText={(p) => `${p.name} ${p.email} ${p.country}`}
          searchPlaceholder={`Search ${tab}`}
          initialSort={{ key: "balance", dir: "desc" }}
          empty={<EmptyState icon={<Building2 />} title={`No ${tab} yet`} />}
        />
      )}
      {selected && <PartySheet party={selected} onClose={() => setSelected(null)} />}
      {adding && <AddPartyDialog kind={kind} onClose={() => setAdding(false)} />}
      {addingProject && <QuickAddProjectDialog onCreated={() => {}} onClose={() => setAddingProject(false)} />}
      {selectedProject && <ProjectSheet projectId={selectedProject} onClose={() => setSelectedProject(null)} />}
    </>
  );
}

/** The projects entries and invoices can be tagged with: code, name and a short look at the note. Click one to read or change its note. */
function ProjectsTable({ projects, loading, onOpen }: { projects: FinanceProject[]; loading: boolean; onOpen: (p: FinanceProject) => void }) {
  const columns: Column<FinanceProject>[] = [
    { key: "code", header: "Code", cell: (p) => <Mono className="whitespace-nowrap text-[12.5px]">{p.code ?? "—"}</Mono>, sortValue: (p) => p.code ?? "" },
    {
      key: "name",
      header: "Project",
      cell: (p) => (
        <span className="flex items-center gap-2">
          <span className="font-medium">{p.projectName ?? p.name}</span>
          {p.active === false && <Badge tone="outline">Archived</Badge>}
        </span>
      ),
      sortValue: (p) => p.projectName ?? p.name,
    },
    {
      key: "notes",
      header: "Notes",
      cell: (p) => <span className="block max-w-[28rem] truncate text-muted-foreground">{p.notes ? p.notes.replace(/\s+/g, " ") : "—"}</span>,
      hideOnMobile: true,
    },
  ];
  return (
    <DataTable
      rows={projects}
      loading={loading}
      columns={columns}
      rowKey={(p) => p.id}
      onRowClick={onOpen}
      searchable
      searchText={(p) => `${p.code ?? ""} ${p.projectName ?? p.name} ${p.notes ?? ""}`}
      searchPlaceholder="Search projects"
      initialSort={{ key: "code", dir: "asc" }}
      empty={<EmptyState icon={<FolderKanban />} title="No projects yet" description="Add a project to tag entries and invoices with it." />}
    />
  );
}

/** One project, with its Notes. */
function ProjectSheet({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const projects = useFinanceProjects();
  const canEdit = useCan("finance.entry_create");
  const update = useUpdateProject();
  const project = projects.data?.find((p) => p.id === projectId);
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent size="lg">
        <SheetHeader>
          <SheetTitle>{project?.projectName ?? project?.name ?? "Project"}</SheetTitle>
          <SheetDescription>{project?.code ? `Project · ${project.code}` : "Project"}</SheetDescription>
        </SheetHeader>
        <SheetBody className="grid content-start gap-6">
          {project && (
            <NotesCard
              value={project.notes}
              canEdit={canEdit}
              onSave={(notes) => update.mutateAsync({ id: project.id, input: { notes } })}
              placeholder="For example: Fixed price of PKR 400,000. The client signs off on each stage by email."
            />
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

function PartySheet({ party: opened, onClose }: { party: Party; onClose: () => void }) {
  const entries = usePartyEntries(opened.id);
  const canEdit = useCan("finance.entry_create");
  const update = useUpdateParty();
  // Read from the list again so the note shown is the saved one after an edit.
  const parties = useParties();
  const party = parties.data?.find((p) => p.id === opened.id) ?? opened;
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent size="lg">
        <SheetHeader>
          <SheetTitle>{party.name}</SheetTitle>
          <SheetDescription>{party.kind === "client" ? "Client" : "Vendor"} · {party.country}</SheetDescription>
        </SheetHeader>
        <SheetBody className="grid content-start gap-6">
          <DetailList
            columns={2}
            items={[
              ["Contact", party.contactName ?? "—"],
              ["Email", party.email ?? "—"],
              ["Currency", party.currency],
              ["Terms", party.terms ?? "—"],
              [party.kind === "client" ? "They owe us" : "We owe them", <Money key="b" value={party.balance} exact className="font-semibold" />],
            ]}
          />
          <NotesCard
            value={party.notes}
            canEdit={canEdit}
            onSave={(notes) => update.mutateAsync({ id: party.id, input: { notes } })}
            placeholder={
              party.kind === "client"
                ? "For example: Pays on the 10th of every month. Ask for a purchase order number first."
                : "For example: Gives 5% off when paid within 10 days. Bank details confirmed by phone."
            }
          />
          <div>
            <p className="mb-2 text-[11.5px] font-semibold uppercase tracking-wider text-muted-foreground">Recent entries</p>
            {entries.isPending ? (
              <ListSkeleton rows={4} />
            ) : !entries.data?.length ? (
              <p className="text-[13px] text-muted-foreground">No entries yet.</p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border">
                {entries.data.map((e) => (
                  <li key={e.id}>
                    <Link href={`/finance/ledger/${e.id}`} className="flex items-center gap-3 px-3 py-2.5 transition hover:bg-muted/50">
                      <span className="grid min-w-0 flex-1 leading-tight">
                        <span className="truncate text-[13px] font-medium">{e.description}</span>
                        <span className="text-[11.5px] text-muted-foreground">
                          <Mono>{e.number}</Mono> · {formatDate(e.date)}
                        </span>
                      </span>
                      <EntryStatusBadge status={e.status} rejected={e.rejected} />
                      <EntryAmount entry={e} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

function AddPartyDialog({ kind, onClose }: { kind: Party["kind"]; onClose: () => void }) {
  const create = useCreateParty();
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [country, setCountry] = React.useState("Pakistan");
  const [currency, setCurrency] = React.useState<Currency>("PKR");
  const [terms, setTerms] = React.useState("Net 30");
  const [notes, setNotes] = React.useState("");
  const emailOk = !email || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a {kind}</DialogTitle>
          <DialogDescription>Used on entries, invoices and bills.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (name.trim().length < 2 || !emailOk) return;
            try {
              await create.mutateAsync({ kind, name: name.trim(), email: email || undefined, country, currency, terms, notes });
              toast.success(`${name.trim()} added`);
              onClose();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : `Couldn't add the ${kind}.`);
            }
          }}
        >
          <Field label="Name" htmlFor="pt-name" required>
            <Input id="pt-name" autoFocus placeholder="For example: Example Technologies" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Billing email" htmlFor="pt-email" error={!emailOk ? "Enter a valid email" : undefined}>
            <Input id="pt-email" type="email" placeholder="accounts@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Country" htmlFor="pt-country">
              <Input id="pt-country" placeholder="For example: Pakistan" value={country} onChange={(e) => setCountry(e.target.value)} />
            </Field>
            <Field label="Currency">
              <SegmentedControl value={currency} onChange={setCurrency} options={[{ value: "PKR", label: "PKR" }, { value: "USD", label: "USD" }]} />
            </Field>
            <Field label="Terms">
              <NativeSelect value={terms} onChange={(e) => setTerms(e.target.value)}>
                {["Due on receipt", "Net 15", "Net 30", "Net 45", "Card on file", "Prepaid"].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </NativeSelect>
            </Field>
          </div>
          <NotesField
            id="pt-notes"
            value={notes}
            onChange={setNotes}
            placeholder={kind === "client" ? "For example: Pays on the 10th of every month. Send invoices to the accounts team." : "For example: Gives 5% off when paid within 10 days."}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={name.trim().length < 2 || !emailOk} loading={create.isPending}>
              Add {kind}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
