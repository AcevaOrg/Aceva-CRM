"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Hourglass, Lock, MailCheck, MoreHorizontal, ShieldCheck, UserCheck, UserPlus, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/controls";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tip } from "@/components/ui/overlays";
import { PageHeader } from "@/components/layout/page-header";
import { RequireAccess } from "@/components/shared/can";
import { DataTable } from "@/components/shared/data-table";
import { EmpChip } from "@/components/shared/emp-chip";
import { LevelMark } from "@/components/shared/level-mark";
import { StatCard } from "@/components/shared/metrics";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { StatusBadge } from "@/components/shared/chips";
import { useTwoStepOff } from "@/features/auth/hooks";
import { useLookup } from "@/hooks/use-directory";
import { LEVEL_LABEL, ROLE_LABEL } from "@/lib/auth/permissions";
import { useCan } from "@/lib/auth/viewer";
import { formatDate, formatDateTime, formatRelative } from "@/lib/dates";
import type { RoleKey } from "@/types";
import { useAccounts, useResendWelcome } from "../hooks";
import { ACCOUNT_STATUS_INFO, TWO_FACTOR_LABEL } from "../logic";
import type { AccountRow, AccountStatus } from "../types";

type Filter = "current" | AccountStatus;

/**
 * /accounts: every employee's login account and where it stands. The Director creates the accounts (adding an employee
 * makes the Emp-ID and the login, and emails a link to set a password); the CEO / Founder / Owner sees them and changes nothing.
 */
export function AccountsScreen() {
  return (
    <RequireAccess permission="people.view_personal">
      <Accounts />
    </RequireAccess>
  );
}

function Accounts() {
  const router = useRouter();
  const query = useAccounts();
  const lookup = useLookup();
  const canCreate = useCan("people.manage");
  const resend = useResendWelcome();
  const twoStepOff = useTwoStepOff();
  const [filter, setFilter] = React.useState<Filter>("current");

  const all = query.data ?? [];
  const count = (s: AccountStatus) => all.filter((a) => a.status === s).length;
  const rows = all.filter((a) => (filter === "current" ? a.status !== "disabled" : a.status === filter));

  const resendWelcome = async (a: AccountRow) => {
    try {
      const r = await resend.mutateAsync(a.empId);
      if (r.welcomeEmailSent) toast.success(`Welcome email sent to ${a.name}`, { description: "It carries a new link to set a password. The old link no longer works." });
      else toast.error("The email could not be sent", { description: "Check the mail settings and try again." });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't send the welcome email.");
    }
  };

  return (
    <>
      <PageHeader
        title="Employee accounts"
        description={
          canCreate
            ? "Every employee has one login account. You create an account by adding the employee: the system makes the Emp-ID and emails a link with which the person sets their own password."
            : "Every employee's login account and where it stands. View only: the Director creates and manages the accounts."
        }
        seal="confidential"
        actions={
          canCreate && (
            <Button asChild>
              <Link href="/people/new">
                <UserPlus /> Create account
              </Link>
            </Button>
          )
        }
      />

      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Accounts" value={all.length - count("disabled")} icon={<Users />} accent="var(--zone-control)" hint="people still with the company" />
        <StatCard label="Active" value={count("active")} icon={<UserCheck />} accent="var(--signal)" hint="have signed in" />
        <StatCard label="Waiting for first sign-in" value={count("new")} icon={<Hourglass />} accent="var(--info)" hint="created, nobody has signed in yet" />
        <StatCard label="Locked" value={count("locked")} icon={<Lock />} accent="var(--danger)" hint="cannot sign in until unlocked" />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <NativeSelect value={filter} onChange={(e) => setFilter(e.target.value as Filter)} className="w-full sm:w-60" aria-label="Show accounts">
          <option value="current">Current accounts</option>
          <option value="new">Waiting for first sign-in</option>
          <option value="active">Active</option>
          <option value="locked">Locked</option>
          <option value="disabled">Closed (left the company)</option>
        </NativeSelect>
        <p className="text-[12.5px] text-muted-foreground" aria-live="polite">
          {query.data ? `${rows.length} ${rows.length === 1 ? "account" : "accounts"}` : " "}
        </p>
      </div>

      {query.isError ? (
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      ) : (
        <DataTable<AccountRow>
          rows={query.isPending ? undefined : rows}
          loading={query.isPending}
          rowKey={(a) => a.empId}
          onRowClick={(a) => router.push(`/people/${a.empId}`)}
          searchable
          searchText={(a) => `${a.name} ${a.empId} ${a.designation} ${a.officialEmail ?? ""}`}
          searchPlaceholder="Find a person or Emp-ID"
          pageSize={20}
          empty={<EmptyState icon={<ShieldCheck />} title="No accounts here" description="Nothing matches this view. Choose another status above." />}
          columns={[
            { key: "person", header: "Person", cell: (a) => <EmpChip empId={a.empId} link={false} />, sortValue: (a) => a.name },
            {
              key: "role",
              header: "Level and role",
              cell: (a) => (
                <span className="inline-flex flex-wrap items-center gap-1.5 text-[12.5px]">
                  <LevelMark level={a.level as 1 | 2 | 3 | 4 | 5} />
                  {/* the server's default Level 5 role is called "employee"; the website's own name for it is Developer / SQA */}
                  {a.roleKey === "employee" ? LEVEL_LABEL[a.level] : (ROLE_LABEL[a.roleKey as RoleKey] ?? a.roleKey)}
                </span>
              ),
              sortValue: (a) => a.level,
              hideOnMobile: true,
            },
            {
              key: "status",
              header: "Account",
              cell: (a) => {
                const info = ACCOUNT_STATUS_INFO[a.status];
                return (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <Tip content={info.hint}>
                      <span>
                        <StatusBadge label={info.label} tone={info.tone} />
                      </span>
                    </Tip>
                    {a.status !== "disabled" && a.status !== "new" && a.mustChangePassword && <Badge tone="warning">Must change password</Badge>}
                  </span>
                );
              },
              sortValue: (a) => a.status,
            },
            ...(twoStepOff ? [] : [{ key: "2fa", header: "Two-step login", cell: (a: AccountRow) => <span className="text-[12.5px]">{TWO_FACTOR_LABEL[a.twoFactor]}</span>, hideOnMobile: true }]),
            {
              key: "last",
              header: "Last sign-in",
              cell: (a) =>
                a.lastSignInAt ? (
                  <Tip content={formatDateTime(a.lastSignInAt)}>
                    <span className="tabular text-[12.5px]">{formatRelative(a.lastSignInAt)}</span>
                  </Tip>
                ) : (
                  <span className="text-[12.5px] text-muted-foreground">Never</span>
                ),
              sortValue: (a) => a.lastSignInAt ?? "",
              hideOnMobile: true,
            },
            {
              key: "created",
              header: "Created",
              cell: (a) => (
                <span className="text-[12.5px]">
                  {formatDate(a.createdAt)}
                  {a.createdBy && <span className="text-muted-foreground"> · by {lookup.employee(a.createdBy)?.name ?? a.createdBy}</span>}
                </span>
              ),
              sortValue: (a) => a.createdAt,
              hideOnMobile: true,
            },
            {
              key: "actions",
              header: "",
              align: "right",
              cell: (a) => (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon-sm" variant="ghost" aria-label={`Actions for ${a.name}`} onClick={(e) => e.stopPropagation()}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem asChild>
                      <Link href={`/people/${a.empId}`}>
                        <Users /> Open profile
                      </Link>
                    </DropdownMenuItem>
                    {canCreate && a.status === "new" && (
                      <DropdownMenuItem onSelect={() => resendWelcome(a)}>
                        <MailCheck /> Send the welcome email again
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ),
            },
          ]}
        />
      )}
    </>
  );
}
