"use client";
import * as React from "react";
import Link from "next/link";
import { serverPartOn } from "@/lib/api/http";
import { toast } from "sonner";
import { ChevronDown, CircleAlert, ListTree, Pencil, Plus, Search, StickyNote } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox, NativeSelect, SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Can, RequireAccess } from "@/components/shared/can";
import { Money } from "@/components/shared/money";
import { NotesField } from "@/components/shared/notes-field";
import { ErrorState, ListSkeleton } from "@/components/shared/states";
import { sumMoney } from "@/features/analysis/money-math";
import { ApiError } from "@/lib/api/mock";
import { cn } from "@/lib/utils";
import type { Currency } from "@/types";
import { useAccounts, useCreateAccount, useUpdateAccount } from "../hooks";
import { GROUP_CODE, GROUP_LABEL, GROUP_ORDER } from "../logic";
import { defaultRoleForNewAccount, OCI_HINT, roleLabel, rolesForGroup, STATEMENT_ROLE_FEEDS, STATEMENT_ROLE_HINT, STATEMENT_ROLE_LABEL, type StatementRole } from "../statement-roles";
import type { Account, AccountGroup } from "../types";
import { AccountNotesSheet } from "./account-notes-sheet";
import { FinanceRoleNote } from "./ledger-bits";

/** The refusals of the statement role (server codes), shown inside the dialog next to the select instead of as a passing toast. */
const ROLE_ERROR_CODES = ["role_group_mismatch", "bank_role_must_be_cash", "oci_equity_only", "mapping_locked"];
const isRoleError = (err: unknown): err is ApiError => err instanceof ApiError && ROLE_ERROR_CODES.includes(err.code);

/** The statement role select (shared by the add dialog and the row editor): only the roles that fit the group, plus "not mapped yet". */
function StatementRoleField({
  id,
  group,
  value,
  onChange,
  disabled,
  locked,
}: {
  id: string;
  group: AccountGroup;
  value: StatementRole | "";
  onChange: (v: StatementRole | "") => void;
  disabled?: boolean;
  /** A bank account is always cash: the select shows that and cannot change. */
  locked?: string;
}) {
  return (
    <Field label="Statement role" htmlFor={id} hint={locked ?? (value ? STATEMENT_ROLE_FEEDS[value] : "Not mapped yet: the statements warn about this account until a role is set.")}>
      <NativeSelect id={id} value={value} disabled={disabled || !!locked} onChange={(e) => onChange(e.target.value as StatementRole | "")}>
        <option value="">Not mapped yet</option>
        {rolesForGroup(group).map((r) => (
          <option key={r} value={r}>
            {STATEMENT_ROLE_LABEL[r]}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

export function AccountsScreen() {
  return (
    <RequireAccess permission="finance.view" mode="404">
      <Accounts />
    </RequireAccess>
  );
}

const GROUP_COLOR: Record<AccountGroup, string> = {
  asset: "var(--chart-1)",
  liability: "var(--chart-3)",
  equity: "var(--chart-4)",
  income: "var(--chart-2)",
  expense: "var(--chart-5)",
};

function Accounts() {
  const q = useAccounts();
  const [search, setSearch] = React.useState("");
  const [open, setOpen] = React.useState<Record<string, boolean>>({});
  const [adding, setAdding] = React.useState(false);
  const [noted, setNoted] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState<Account | null>(null);
  const accounts = q.data ?? [];
  const unmapped = accounts.filter((a) => !a.isHeader && a.active && a.statementRole === null).length;
  const needle = search.trim().toLowerCase();
  const matches = (a: Account) => !needle || a.code.includes(needle) || a.name.toLowerCase().includes(needle);

  const childrenOf = (id: string) => accounts.filter((a) => a.parentId === id);

  const renderRows = (list: Account[], depth: number): React.ReactNode[] =>
    list.flatMap((a) => {
      const kids = childrenOf(a.id);
      const visibleKids = kids.filter((k) => matches(k));
      if (!matches(a) && !visibleKids.length) return [];
      return [
        <li
          key={a.id}
          className={cn("grid grid-cols-[1fr_auto] items-center gap-3 border-b border-border px-5 py-2 last:border-0", a.isHeader && "bg-muted/40")}
          style={{ paddingLeft: 20 + depth * 22 }}
        >
          <span className="flex min-w-0 items-center gap-3">
            <span className="w-11 shrink-0 font-mono text-[12.5px] text-muted-foreground">{a.code}</span>
            <button type="button" onClick={() => setNoted(a.id)} title="Open the details and notes" className={cn("truncate text-left text-[13.5px] hover:underline", a.isHeader ? "font-semibold" : "font-medium")}>
              {a.name}
            </button>
            {a.notes && <StickyNote className="size-3.5 shrink-0 text-muted-foreground" aria-label="Has a note" />}
            {a.currency === "USD" && <Badge tone="info">USD</Badge>}
            {a.isBank && <Badge tone="outline">Bank</Badge>}
            {a.kind === "accumulated_depreciation" && <Badge tone="outline">Contra</Badge>}
            {!a.isHeader && a.statementRole !== undefined && (
              <Badge tone={a.statementRole === null ? "warning" : "outline"} title="Statement role: which line of the financial statements this account feeds">
                {a.statementRole === null ? "Role not set" : roleLabel(a.statementRole)}
              </Badge>
            )}
            {a.isOci && <Badge tone="info">OCI</Badge>}
          </span>
          <span className="flex items-center gap-2">
            <span className="grid justify-items-end leading-tight">
              <Money value={a.balance} exact className={cn("text-[13px]", a.isHeader && "font-semibold")} />
              {a.foreignBalance && <Money value={a.foreignBalance} exact className="text-[11.5px] text-muted-foreground" />}
            </span>
            {!a.isHeader && (
              <Can permission="finance.entry_create">
                <Button variant="ghost" size="icon" aria-label={`Edit the statement role of ${a.code} ${a.name}`} onClick={() => setEditing(a)}>
                  <Pencil />
                </Button>
              </Can>
            )}
          </span>
        </li>,
        ...renderRows(kids, depth + 1),
      ];
    });

  return (
    <>
      <PageHeader
        title="Chart of accounts"
        description="Five groups with number codes. The finance person sets these up; balances come from posted entries only."
        seal="confidential"
        actions={
          <Can permission="finance.entry_create">
            <Button onClick={() => setAdding(true)}>
              <Plus /> Add account
            </Button>
          </Can>
        }
      />
      <FinanceRoleNote className="mb-4" prepares="sets up the chart of accounts" />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-80">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find by code or name" className="pl-8" aria-label="Find account" />
        </div>
        <Button variant="ghost" size="sm" onClick={() => setOpen(Object.fromEntries(GROUP_ORDER.map((g) => [g, false])))}>
          Collapse all
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setOpen({})}>
          Expand all
        </Button>
        {serverPartOn(["m10"]) && (
          <Link href="/finance/statements?type=trial-balance" className="ml-auto text-[13px] font-medium text-primary hover:underline">
            Open the trial balance
          </Link>
        )}
      </div>

      {q.isPending ? (
        <ListSkeleton rows={10} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="grid gap-4">
          {unmapped > 0 && (
            <p role="status" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[12.5px]">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
              <span>
                {unmapped} {unmapped === 1 ? "account has" : "accounts have"} no statement role yet, so the financial statements warn about {unmapped === 1 ? "it" : "them"}. {STATEMENT_ROLE_HINT}
              </span>
            </p>
          )}
          {GROUP_ORDER.map((g) => {
            const inGroup = accounts.filter((a) => a.group === g);
            if (!inGroup.length) return null;
            // The demo chart has one header account per group (1000 Assets, 2000 Liabilities, ...). The chart on the server need not
            // have one: then the accounts of the group that have no parent are listed directly under the group.
            const root = inGroup.find((a) => a.isHeader && a.code === GROUP_CODE[g]);
            const inGroupIds = new Set(inGroup.map((a) => a.id));
            const top = inGroup.filter((a) => a !== root && (!a.parentId || a.parentId === root?.id || !inGroupIds.has(a.parentId)));
            const rows = renderRows(top, 0);
            if (needle && !rows.length) return null;
            const isOpen = open[g] !== false || !!needle;
            // A header that holds every other account of its group already carries the group's total; otherwise each account's own
            // balance is added up (exactly, never through a float).
            const total: Account["balance"] =
              root && inGroup.every((a) => a === root || a.parentId) ? root.balance : { amount: sumMoney(inGroup.map((a) => a.balance.amount)), currency: "PKR" };
            return (
              <Card key={g} className="overflow-hidden">
                <button
                  type="button"
                  onClick={() => setOpen((o) => ({ ...o, [g]: !isOpen }))}
                  aria-expanded={isOpen}
                  className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition hover:bg-muted/40"
                >
                  <span className="flex items-center gap-3">
                    <span className="h-7 w-1.5 rounded-full" style={{ background: GROUP_COLOR[g] }} aria-hidden />
                    <span className="font-mono text-[13px] text-muted-foreground">{GROUP_CODE[g]}</span>
                    <span className="text-[15px] font-semibold">{GROUP_LABEL[g]}</span>
                    <span className="text-[12px] text-muted-foreground">{inGroup.filter((a) => !a.isHeader).length} accounts</span>
                  </span>
                  <span className="flex items-center gap-3">
                    <Money value={total} exact className="text-[14px] font-semibold" />
                    <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", !isOpen && "-rotate-90")} />
                  </span>
                </button>
                {isOpen && <ul className="border-t border-border">{rows}</ul>}
              </Card>
            );
          })}
          <p className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
            <ListTree className="size-4" /> Income and expense balances are for all time; the income statement shows them for any period.
          </p>
        </div>
      )}
      {adding && <AddAccountDialog accounts={accounts} onClose={() => setAdding(false)} />}
      {noted && <AccountNotesSheet accountId={noted} onClose={() => setNoted(null)} />}
      {editing && <EditRoleDialog account={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

/** Row editor: change the statement role (and, for equity, the OCI flag) of one account. A reason is required and the change is logged. */
function EditRoleDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const update = useUpdateAccount();
  const startRole = account.statementRole ?? "";
  const [role, setRole] = React.useState<StatementRole | "">(startRole);
  const [isOci, setIsOci] = React.useState(!!account.isOci);
  const [reason, setReason] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const changed = role !== startRole || isOci !== !!account.isOci;
  const valid = changed && reason.trim().length >= 5;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Statement role of {account.code} · {account.name}
          </DialogTitle>
          <DialogDescription>{STATEMENT_ROLE_HINT}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!valid) return;
            setError(null);
            try {
              await update.mutateAsync({
                id: account.id,
                ...(role !== startRole ? { statementRole: role === "" ? null : role } : {}),
                ...(isOci !== !!account.isOci ? { isOci } : {}),
                reason: reason.trim(),
              });
              toast.success(`Account ${account.code} · ${account.name} updated`, { description: "The change and your reason are saved in the audit log." });
              onClose();
            } catch (err) {
              // The server's own words (400 role_group_mismatch, bank_role_must_be_cash, oci_equity_only; 409 mapping_locked) stay next to the select.
              if (isRoleError(err)) setError(err.message);
              else toast.error(err instanceof Error ? err.message : "Couldn't save the change.");
            }
          }}
        >
          <StatementRoleField
            id="acc-edit-role"
            group={account.group}
            value={role}
            onChange={(v) => {
              setRole(v);
              setError(null);
            }}
            locked={account.isBank ? "A bank account is always cash, so its role cannot change." : undefined}
          />
          {account.group === "equity" && (
            <div className="flex items-start gap-2">
              <Checkbox id="acc-edit-oci" checked={isOci} onCheckedChange={(v) => setIsOci(v === true)} className="mt-0.5" />
              <label htmlFor="acc-edit-oci" className="grid gap-0.5 text-[13px]">
                <span className="font-medium">Other comprehensive income (OCI)</span>
                <span className="text-xs text-muted-foreground">{OCI_HINT}</span>
              </label>
            </div>
          )}
          <Field label="Reason for the change" htmlFor="acc-edit-reason" required hint="At least 5 characters. It is saved in the audit log.">
            <Textarea id="acc-edit-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. The accountant confirmed this is a loan" />
          </Field>
          {error && (
            <p role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
              <CircleAlert className="mt-0.5 size-4 shrink-0" /> {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid} loading={update.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddAccountDialog({ accounts, onClose }: { accounts: Account[]; onClose: () => void }) {
  const create = useCreateAccount();
  const [group, setGroup] = React.useState<AccountGroup>("expense");
  const [code, setCode] = React.useState("");
  const [name, setName] = React.useState("");
  const [parentOverride, setParentId] = React.useState<string | null>(null);
  const [currency, setCurrency] = React.useState<Currency>("PKR");
  const [notes, setNotes] = React.useState("");
  // Module 10: what the account IS in the statements. Income and expense start with the server's own default; the rest start empty.
  const [role, setRole] = React.useState<StatementRole | "">(defaultRoleForNewAccount("expense") ?? "");
  const [isOci, setIsOci] = React.useState(false);
  const [roleError, setRoleError] = React.useState<string | null>(null);
  const prefix = GROUP_CODE[group][0];
  const headers = accounts.filter((a) => a.isHeader && a.group === group);
  const codeError = code && (!/^\d{4}$/.test(code) ? "Use 4 digits" : code[0] !== prefix ? `${GROUP_LABEL[group]} codes start with ${prefix}` : accounts.some((a) => a.code === code) ? "This code is already used" : undefined);
  const valid = code && !codeError && name.trim().length >= 3;

  const parentId = parentOverride ?? accounts.find((a) => a.code === GROUP_CODE[group])?.id ?? "";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add an account</DialogTitle>
          <DialogDescription>The finance person adds new accounts. Codes follow the group: 1000 assets, 2000 liabilities, 3000 equity, 4000 income, 5000 expenses.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!valid) return;
            setRoleError(null);
            try {
              await create.mutateAsync({
                code,
                name: name.trim(),
                group,
                parentId: parentId || undefined,
                currency,
                notes,
                statementRole: role === "" ? null : role,
                ...(group === "equity" && isOci ? { isOci: true } : {}),
              });
              toast.success(`Account ${code} · ${name.trim()} added`, { description: "The change is saved in the audit log." });
              onClose();
            } catch (err) {
              // The server's own words for a role it refuses stay next to the select; anything else is a toast as before.
              if (isRoleError(err)) setRoleError(err.message);
              else toast.error(err instanceof Error ? err.message : "Couldn't add the account.");
            }
          }}
        >
          <Field label="Group">
            <NativeSelect
              value={group}
              onChange={(e) => {
                const g = e.target.value as AccountGroup;
                setGroup(g);
                setParentId(null);
                setRole(defaultRoleForNewAccount(g) ?? "");
                setIsOci(false);
                setRoleError(null);
              }}
            >
              {GROUP_ORDER.map((g) => (
                <option key={g} value={g}>
                  {GROUP_CODE[g]} · {GROUP_LABEL[g]}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <div className="grid gap-4 sm:grid-cols-[140px_1fr]">
            <Field label="Code" htmlFor="acc-code" required error={codeError || undefined}>
              <Input id="acc-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder={`${prefix}…`} className="font-mono" />
            </Field>
            <Field label="Name" htmlFor="acc-name" required>
              <Input id="acc-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Training and courses" />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Under">
              <NativeSelect value={parentId} onChange={(e) => setParentId(e.target.value)}>
                {!headers.some((h) => h.code === GROUP_CODE[group]) && <option value="">Top of the group</option>}
                {headers.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.code} · {h.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Currency">
              <SegmentedControl value={currency} onChange={setCurrency} options={[{ value: "PKR", label: "PKR" }, { value: "USD", label: "USD" }]} />
            </Field>
          </div>
          <StatementRoleField
            id="acc-role"
            group={group}
            value={role}
            onChange={(v) => {
              setRole(v);
              setRoleError(null);
            }}
          />
          {group === "equity" && (
            <div className="flex items-start gap-2">
              <Checkbox id="acc-oci" checked={isOci} onCheckedChange={(v) => setIsOci(v === true)} className="mt-0.5" />
              <label htmlFor="acc-oci" className="grid gap-0.5 text-[13px]">
                <span className="font-medium">Other comprehensive income (OCI)</span>
                <span className="text-xs text-muted-foreground">{OCI_HINT}</span>
              </label>
            </div>
          )}
          <p className="text-xs text-muted-foreground">{STATEMENT_ROLE_HINT}</p>
          {roleError && (
            <p role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
              <CircleAlert className="mt-0.5 size-4 shrink-0" /> {roleError}
            </p>
          )}
          <NotesField id="acc-notes" value={notes} onChange={setNotes} placeholder="For example: Used for the monthly hosting card. Reviewed every quarter." />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid} loading={create.isPending}>
              Add account
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
