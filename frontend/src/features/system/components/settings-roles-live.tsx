"use client";
/**
 * Account roles in LIVE mode (m9): the accounts that automatic postings use (bills, invoices, payroll, advances, exchange
 * differences), found by role and never by code. A bill cannot be saved until "Accounts payable" has an account, an invoice
 * until "Accounts receivable" has one, and so on. The accountant adds the accounts on the Accounts screen; the Director gives each
 * role to one of them here (finance.authority_manage). Every change asks for a reason and for the password (and code) again, and
 * is kept in the audit log. The server checks the account again (group, PKR, not a bank account, not archived, no sub-accounts).
 * The roles that carry a balance cannot be moved once an entry has been posted to their account.
 */
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CircleCheck, Save, TriangleAlert } from "lucide-react";
import type { AccountView, SystemAccountRoleView } from "@aceva/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/controls";
import { Skeleton } from "@/components/ui/misc";
import { useReason, useStepUp } from "@/components/shared/dialogs";
import { ErrorState } from "@/components/shared/states";
import { http, isLive } from "@/lib/api/http";
import { useCan } from "@/lib/auth/viewer";
import { candidatesForRole, groupWords, ROLE_USE, rolesWithoutAccount } from "../account-roles";
import { SettingRow } from "./settings-sections-work";

const KEY = ["m9-settings", "account-roles"] as const;

function useRolesData() {
  const roles = useQuery({ queryKey: [...KEY, "roles"], queryFn: () => http.get<SystemAccountRoleView[]>("/settings/finance/account-roles") });
  const accounts = useQuery({ queryKey: [...KEY, "accounts"], queryFn: () => http.get<AccountView[]>("/accounts") });
  return { roles, accounts };
}

export function AccountRolesSection() {
  // The demo (no server) has no books to post to.
  if (!isLive("m9")) {
    return (
      <Card>
        <CardContent className="pt-6 text-[13px] text-muted-foreground">Account roles belong to the live books. They are not connected in this demo.</CardContent>
      </Card>
    );
  }
  return <LiveAccountRoles />;
}

function LiveAccountRoles() {
  const { roles, accounts } = useRolesData();
  if (roles.isError) return <ErrorState error={roles.error} onRetry={() => roles.refetch()} />;
  if (accounts.isError) return <ErrorState error={accounts.error} onRetry={() => accounts.refetch()} />;
  if (!roles.data || !accounts.data) return <Skeleton className="h-96 rounded-xl" />;
  return <RolesForm roles={roles.data} accounts={accounts.data} />;
}

function RolesForm({ roles, accounts }: { roles: SystemAccountRoleView[]; accounts: AccountView[] }) {
  const can = useCan("finance.authority_manage"); // the Director only; the server checks it too
  const qc = useQueryClient();
  const askReason = useReason();
  const stepUp = useStepUp();
  // The account picked in each row but not saved yet.
  const [picked, setPicked] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState<string | null>(null);
  const missing = rolesWithoutAccount(roles);

  const save = async (role: SystemAccountRoleView, accountId: string) => {
    const target = accounts.find((a) => a.id === accountId);
    if (!target) return;
    const title = role.account ? `Move "${role.label}" to account ${target.code}` : `Use account ${target.code} for "${role.label}"`;
    const reason = await askReason({ title, description: "From now on automatic postings use this account. Your reason is kept in the audit log.", confirmLabel: "Continue", minLength: 5 });
    if (!reason) return;
    if (!(await stepUp({ action: title, detail: "Account roles need your password (and code) again." }))) return;
    setBusy(role.role);
    try {
      await http.put(`/settings/finance/account-roles/${role.role}`, { accountId, reason });
      toast.success("Saved", { description: `${role.label}: account ${target.code}. Logged in the audit trail.` });
      setPicked((p) => {
        const next = { ...p };
        delete next[role.role];
        return next;
      });
      await qc.invalidateQueries({ queryKey: KEY });
      await qc.invalidateQueries({ queryKey: ["ledger"] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        {missing.length > 0 ? (
          <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/12 px-3 py-2 text-[12.5px]">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>
              {missing.length} of {roles.length} roles have no account yet. A posting that needs one is refused: for example a bill cannot be saved until Accounts payable has an account.
              {can ? " Add the accounts on the Accounts screen first, then choose them here." : " The Director chooses them here, after the accountant has added the accounts."}
            </span>
          </p>
        ) : (
          <p className="flex items-start gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-[12.5px]">
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
            All {roles.length} roles have an account.
          </p>
        )}

        {roles.map((r) => {
          const candidates = candidatesForRole(r, accounts);
          const current = r.account?.id ?? "";
          const choice = picked[r.role] ?? current;
          const changed = !!choice && choice !== current;
          const hint = [ROLE_USE[r.role], r.carriesBalance ? "Cannot be moved once an entry has been posted to its account." : null].filter(Boolean).join(" ");
          return (
            <SettingRow key={r.role} label={r.label} htmlFor={`role-${r.role}`} hint={hint}>
              {can ? (
                candidates.length === 0 ? (
                  <p className="text-[12.5px] text-muted-foreground">
                    No free {groupWords(r.groups)} account in PKR. <Link href="/finance/accounts" className="font-medium text-primary hover:underline">Add one on the Accounts screen</Link>.
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <NativeSelect id={`role-${r.role}`} className="min-w-0 flex-1" value={choice} onChange={(e) => setPicked((p) => ({ ...p, [r.role]: e.target.value }))} disabled={busy !== null}>
                      {!current && <option value="">Choose an account…</option>}
                      {candidates.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} · {a.name}
                        </option>
                      ))}
                    </NativeSelect>
                    <Button size="sm" onClick={() => save(r, choice)} disabled={!changed || busy !== null} loading={busy === r.role}>
                      <Save /> {current ? "Move" : "Assign"}
                    </Button>
                  </div>
                )
              ) : r.account ? (
                <p className="text-[13px] font-medium">
                  {r.account.code} · {r.account.name}
                </p>
              ) : (
                <Badge tone="warning">Not assigned</Badge>
              )}
            </SettingRow>
          );
        })}
      </CardContent>
    </Card>
  );
}
