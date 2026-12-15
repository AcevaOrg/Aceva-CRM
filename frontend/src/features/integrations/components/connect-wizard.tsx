"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { isApolloTool } from "@aceva/contracts";
import { Check, CircleAlert, CircleCheck, CircleX, KeyRound, Lock, Plug, Plus, ShieldCheck, Trash2, UserPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SegmentedControl, Switch } from "@/components/ui/controls";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton, Table, TBody, TD, TH, THead, TR } from "@/components/ui/misc";
import { PageHeader } from "@/components/layout/page-header";
import { NotFoundBlock, RequireAccess } from "@/components/shared/can";
import { FreshnessStamp } from "@/components/shared/chips";
import { useStepUp } from "@/components/shared/dialogs";
import { EmployeeSelect } from "@/components/shared/pickers";
import { ErrorState, ListSkeleton } from "@/components/shared/states";
import { useUrlState } from "@/hooks/use-url-state";
import { isLive } from "@/lib/api/http";
import { useCan } from "@/lib/auth/viewer";
import { formatDateTime } from "@/lib/dates";
import { cn } from "@/lib/utils";
import {
  useAddMailbox, useChangeMailboxPassword, useLinkUser, useMailboxes, usePauseMailbox, useRemoveConnection, useRemoveMailbox, useSaveKey,
  useSetMailboxOwner, useTestConnection, useTestMailbox, useTool, useUpdateConnection,
} from "../hooks";
import { isKnownTool, toolMeta } from "../logic";
import type { MailboxStat, TestResult, ToolConnection, ToolId, ToolUserLink } from "../types";
import { ConnectionBadge, KeyMask, ToolTile } from "./tool-ui";

type Step = "about" | "key" | "test" | "users" | "mailboxes" | "schedule";
const STEP_LABEL: Record<Step, string> = {
  about: "What it reads",
  key: "Key",
  test: "Test connection",
  users: "Link users",
  mailboxes: "Mailboxes",
  schedule: "Schedule and turn on",
};
/** Salesforce is advice only: it is not connected (Module 15 already does this job). Every Apollo account has the same steps. */
const STEPS: Record<"apollo" | "millionverifier" | "mailboxes" | "hubspot" | "salesforce", Step[]> = {
  apollo: ["about", "key", "test", "users", "schedule"],
  millionverifier: ["about", "key", "test", "schedule"],
  mailboxes: ["about", "mailboxes", "schedule"],
  hubspot: ["about", "key", "test", "users", "schedule"],
  salesforce: ["about"],
};
const stepsFor = (tool: ToolId) => (isApolloTool(tool) ? STEPS.apollo : STEPS[tool as keyof typeof STEPS]);

const failed = (fallback: string) => (e: unknown) => toast.error(e instanceof Error ? e.message : fallback);
const isOn = (c: ToolConnection) => c.status === "working" || c.status === "failing" || c.status === "paused";

export function ConnectWizardScreen({ tool }: { tool: string }) {
  if (!isKnownTool(tool)) return <NotFoundBlock />;
  return (
    <RequireAccess permission="integrations.view">
      <Wizard tool={tool} />
    </RequireAccess>
  );
}

function Wizard({ tool }: { tool: ToolId }) {
  const q = useTool(tool);
  const m = toolMeta(tool, q.data?.connection.displayName);
  const canManage = useCan("integrations.manage");
  const [wanted, setStep] = useUrlState<Step>("step", "about");
  const [test, setTest] = React.useState<TestResult | null>(null);

  if (q.isPending)
    return (
      <div className="grid gap-4 pt-6">
        <Skeleton className="h-24" />
        <Skeleton className="h-80" />
      </div>
    );
  if (q.isError)
    return (
      <>
        <PageHeader title={m.name} back={{ href: "/integrations", label: "Integrations" }} />
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </>
    );
  const { connection: c, users } = q.data;
  const steps = stepsFor(tool);
  const step = steps.includes(wanted) ? wanted : "about";
  const done: Record<Step, boolean> = {
    about: true,
    key: !!c.keyLast4,
    test: !!c.testedAt || c.status === "working",
    users: users.length > 0 && users.every((u) => u.empId || u.gone),
    mailboxes: c.status !== "not_connected",
    schedule: c.status === "working",
  };
  const idx = steps.indexOf(step);
  const next = () => setStep(steps[Math.min(steps.length - 1, idx + 1)]);

  return (
    <>
      <PageHeader
        title={m.name}
        description={tool === "salesforce" ? "Not connected on purpose: the Sales module already does this job." : c.status === "not_connected" ? "Connect this tool step by step. Every step is saved in the audit log." : "Manage the connection. Every change is saved in the audit log."}
        back={{ href: "/integrations", label: "Integrations" }}
        seal="highly"
        meta={
          <>
            <ToolTile tool={tool} size={22} />
            <ConnectionBadge status={c.status} />
            {c.lastSuccessAt && <FreshnessStamp source="Last sync" at={c.lastSuccessAt} />}
          </>
        }
      />
      {!canManage && (
        <p className="mb-5 flex items-center gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-[12.5px]">
          <Lock className="size-4 text-info" /> View only. The CTO and the Director add, test, change or remove a connection.
        </p>
      )}
      <div className="grid gap-5 lg:grid-cols-[240px_minmax(0,1fr)]">
        <ol className="flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible" aria-label="Steps">
          {steps.map((s, i) => (
            <li key={s}>
              <button
                onClick={() => setStep(s)}
                aria-current={s === step ? "step" : undefined}
                className={cn(
                  "flex w-full items-center gap-3 whitespace-nowrap rounded-lg px-3 py-2.5 text-left text-[13px] transition hover:bg-muted",
                  s === step && "bg-card font-semibold shadow-strata ring-1 ring-border",
                )}
              >
                <span
                  className={cn(
                    "grid size-6 shrink-0 place-content-center rounded-full text-[11px] font-bold",
                    done[s] ? "bg-success text-white" : s === step ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
                  )}
                >
                  {done[s] ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
                </span>
                {STEP_LABEL[s]}
              </button>
            </li>
          ))}
        </ol>
        <div className="min-w-0">
          {step === "about" && <AboutStep tool={tool} onNext={steps.length > 1 ? next : undefined} />}
          {step === "key" && <KeyStep c={c} canManage={canManage} onNext={() => { setTest(null); next(); }} />}
          {step === "test" && <TestStep c={c} canManage={canManage} result={test} setResult={setTest} onNext={next} />}
          {step === "users" && <UsersStep tool={tool} users={users} canManage={canManage} onNext={next} />}
          {step === "mailboxes" && <MailboxesStep canManage={canManage} onNext={next} />}
          {step === "schedule" && <ScheduleStep c={c} canManage={canManage} />}
          {c.removable && canManage && <RemoveAccountCard c={c} />}
        </div>
      </div>
    </>
  );
}

function StepCard({ title, description, children, footer }: { title: string; description?: string; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{title}</CardTitle>
          {description && <p className="text-[12.5px] text-muted-foreground">{description}</p>}
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        {children}
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">{footer}</div>}
      </CardContent>
    </Card>
  );
}

function AboutStep({ tool, onNext }: { tool: ToolId; onNext?: () => void }) {
  const m = toolMeta(tool);
  return (
    <StepCard
      title="What this connection reads"
      description="Read only. Aceva never sends emails or changes anything inside the tool; the only thing it sends out is email addresses to MillionVerifier for checking."
      footer={onNext ? <Button onClick={onNext}>Continue</Button> : undefined}
    >
      {m.advice && (
        <p className="flex gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-[13px]">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-[oklch(0.6_0.14_70)]" /> {m.advice}
        </p>
      )}
      <dl className="grid gap-3 text-[13px]">
        {[
          ["What the system reads", m.reads],
          ["How", m.how],
          ["Limits and notes", m.limits],
        ].map(([k, v]) => (
          <div key={k} className="grid gap-1 rounded-lg border border-border p-3 sm:grid-cols-[180px_1fr]">
            <dt className="text-[11.5px] font-semibold uppercase tracking-wider text-muted-foreground">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {isApolloTool(tool) && (
        <p className="rounded-lg border border-info/30 bg-info/10 px-3 py-2.5 text-[13px]">
          Each Apollo account has its own key, users, sync and alerts, and a problem in one doesn&apos;t stop the others. A salesperson holds a seat in only one Apollo account, and an email seen through two accounts (or an account and a mailbox) is counted once.
        </p>
      )}
      <p className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
        <ShieldCheck className="size-4 text-seal-own" /> Email text, call recordings and private messages are never read or stored.
      </p>
    </StepCard>
  );
}

function KeyStep({ c, canManage, onNext }: { c: ToolConnection; canManage: boolean; onNext: () => void }) {
  const m = toolMeta(c.tool, c.displayName);
  const [key, setKey] = React.useState("");
  const [changing, setChanging] = React.useState(!c.keyLast4);
  const save = useSaveKey();
  const remove = useRemoveConnection();
  const stepUp = useStepUp();
  const ready = key.trim().length >= 10;

  const submit = async () => {
    if (!(await stepUp({ action: `${c.keyLast4 ? "Change" : "Save"} the ${m.name} key`, detail: "API keys are highly confidential. This is a security event." }))) return;
    save.mutate(
      { tool: c.tool, key },
      {
        onSuccess: (r) => {
          toast.success("Key encrypted and saved", { description: `Only ••••${r.keyLast4} is shown from now on. Test it next.` });
          setKey("");
          setChanging(false);
          onNext();
        },
        onError: failed("Couldn't save the key."),
      },
    );
  };

  const removeKey = async () => {
    if (!(await stepUp({ action: `Remove the ${m.name} connection`, detail: "The key is deleted and the connection is turned off. This is a security event." }))) return;
    remove.mutate(c.tool, {
      onSuccess: () => {
        toast(`${m.name} removed`);
        setChanging(true);
      },
      onError: failed("Couldn't remove the connection."),
    });
  };

  return (
    <StepCard
      title={m.keyLabel}
      description="Encrypted with AES-256 as soon as it's saved. It is never shown again and never sent to a browser; you'll only see the last 4 characters."
      footer={
        changing ? (
          <>
            {c.keyLast4 && (
              <Button variant="outline" onClick={() => setChanging(false)}>
                Cancel
              </Button>
            )}
            <Button disabled={!canManage || !ready} loading={save.isPending} onClick={submit}>
              <KeyRound /> Save key
            </Button>
          </>
        ) : (
          <Button onClick={onNext}>Continue</Button>
        )
      }
    >
      {c.keyLast4 && !changing ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 p-4">
          <div className="flex items-center gap-3">
            <span className="grid size-9 place-content-center rounded-lg bg-card shadow-strata">
              <Lock className="size-4 text-muted-foreground" />
            </span>
            <div>
              <p className="text-[13px] font-medium">Saved key</p>
              <KeyMask last4={c.keyLast4} className="text-[14px]" />
              {c.keySetAt && <p className="text-[11.5px] text-muted-foreground">Saved {formatDateTime(c.keySetAt)}</p>}
              {c.keyRotationDueAt && <p className="text-[11.5px] text-muted-foreground">Change it by {formatDateTime(c.keyRotationDueAt)}</p>}
            </div>
          </div>
          {canManage && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setChanging(true)}>
                Change key
              </Button>
              {!c.removable && (
                <Button variant="ghost" loading={remove.isPending} onClick={removeKey}>
                  <Trash2 /> Remove
                </Button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="grid gap-4">
          <Field
            label={m.keyLabel}
            htmlFor="tool-key"
            hint={
              isApolloTool(c.tool)
                ? "A master key can open the whole Apollo account. It's changed every 3 months and when anyone who saw it leaves."
                : isLive("m16")
                  ? "Paste it once."
                  : "Paste it once. Demo: any 10 or more characters; a key containing “bad” fails the test."
            }
          >
            <Input id="tool-key" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} disabled={!canManage} className="font-mono" placeholder="Paste the key" />
          </Field>
        </div>
      )}
    </StepCard>
  );
}

function TestOutcome({ result }: { result: TestResult }) {
  return result.ok ? (
    <div className="rounded-xl border border-success/30 bg-success/8 p-4">
      <p className="flex items-center gap-2 text-[13.5px] font-semibold">
        <CircleCheck className="size-4 text-success" /> It works. It can read:
      </p>
      <ul className="mt-2 grid gap-1 pl-6 text-[13px]">
        {result.canRead.map((r) => (
          <li key={r} className="list-disc">
            {r}
          </li>
        ))}
      </ul>
      {!!result.cannotRead?.length && (
        <>
          <p className="mt-3 text-[13px] font-semibold">It cannot read:</p>
          <ul className="mt-1 grid gap-1 pl-6 text-[13px] text-muted-foreground">
            {result.cannotRead.map((r) => (
              <li key={r} className="list-disc">
                {r}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  ) : (
    <p className="flex items-center gap-2 rounded-xl border border-danger/35 bg-danger/8 p-4 text-[13.5px]">
      <CircleX className="size-4 shrink-0 text-danger" /> {result.error}
    </p>
  );
}

function TestStep({ c, canManage, result, setResult, onNext }: { c: ToolConnection; canManage: boolean; result: TestResult | null; setResult: (r: TestResult) => void; onNext: () => void }) {
  const test = useTestConnection();
  return (
    <StepCard
      title="Test connection"
      description="Checks the key works and shows what it can read. A passed test is needed before the connection can be turned on."
      footer={
        <>
          {canManage && (
            <Button variant="outline" loading={test.isPending} disabled={!c.keyLast4} onClick={() => test.mutate(c.tool, { onSuccess: setResult, onError: failed("The test could not run.") })}>
              <Plug /> Test connection
            </Button>
          )}
          <Button disabled={canManage && !result?.ok && !c.testedAt && !isOn(c)} onClick={onNext}>
            Continue
          </Button>
        </>
      }
    >
      {!c.keyLast4 && <p className="text-[13px] text-muted-foreground">Save a key first.</p>}
      {result && <TestOutcome result={result} />}
      {!result && c.testedAt && <p className="text-[13px] text-muted-foreground">Last passed test: {formatDateTime(c.testedAt)}.</p>}
    </StepCard>
  );
}

function UsersStep({ tool, users, canManage, onNext }: { tool: ToolId; users: ToolUserLink[]; canManage: boolean; onNext: () => void }) {
  const link = useLinkUser();
  const unmatched = users.filter((u) => !u.empId && !u.gone).length;
  const setLink = (u: ToolUserLink, empId: string) =>
    link.mutate(
      { tool, externalUserId: u.externalUserId, empId: empId || null },
      {
        onSuccess: () => toast.success(empId ? `${u.name} linked to ${empId}` : `${u.name} unlinked`, { description: empId ? "Waiting items are now counted for them." : "The history stays with the person who held the link." }),
        onError: failed("Couldn't change the link."),
      },
    );
  return (
    <StepCard
      title="Link users to Emp-IDs"
      description="Link each tool user to a salesperson (Sales only). Activity from an unlinked user waits in the unmatched list and isn't counted for anyone."
      footer={<Button onClick={onNext}>Continue</Button>}
    >
      {unmatched > 0 && (
        <p className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[12.5px]">
          <UserPlus className="size-4" /> {unmatched} user{unmatched === 1 ? "" : "s"} not linked yet.
        </p>
      )}
      {!users.length ? (
        <p className="text-[13px] text-muted-foreground">No tool users yet. They are listed after a passed test or the first sync.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <Table>
            <THead>
              <tr>
                <TH>Tool user</TH>
                <TH>Emp-ID</TH>
                <TH className="w-32">Status</TH>
              </tr>
            </THead>
            <TBody>
              {users.map((u) => (
                <TR key={u.externalUserId}>
                  <TD>
                    <span className="grid">
                      <span className="font-medium">{u.name}</span>
                      {u.email !== u.name && <span className="font-mono text-[11.5px] text-muted-foreground">{u.email}</span>}
                      {u.gone && <span className="text-[11.5px] text-muted-foreground">No longer listed by the tool</span>}
                    </span>
                  </TD>
                  <TD className="min-w-56">
                    {canManage ? (
                      <span className="grid gap-1">
                        <EmployeeSelect
                          value={u.empId ?? ""}
                          placeholder="Not linked"
                          filter={(e) => e.role === "sales" || e.empId === u.empId}
                          onChange={(empId) => setLink(u, empId)}
                        />
                        {!u.empId && !u.gone && u.suggestedEmpId && (
                          <Button size="sm" variant="outline" className="justify-self-start" disabled={link.isPending} onClick={() => u.suggestedEmpId && setLink(u, u.suggestedEmpId)}>
                            Link to {u.suggestedEmpId} (same email)
                          </Button>
                        )}
                      </span>
                    ) : (
                      <span className="font-mono text-[12.5px]">{u.empId ?? "Not linked"}</span>
                    )}
                  </TD>
                  <TD>
                    <span className="grid justify-items-start gap-0.5">
                      {u.empId ? <Badge tone="success">Linked</Badge> : <Badge tone="warning">Unmatched</Badge>}
                      {!!u.waitingItems && <span className="text-[11.5px] text-muted-foreground">{u.waitingItems} waiting</span>}
                    </span>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
    </StepCard>
  );
}

function MailboxesStep({ canManage, onNext }: { canManage: boolean; onNext: () => void }) {
  const q = useMailboxes();
  return (
    <StepCard
      title="Outreach mailboxes"
      description="Each mailbox has its own read-only login. Passwords are encrypted at once and nothing of them is ever shown again. Only sender, receiver, date and subject are read."
      footer={<Button onClick={onNext}>Continue</Button>}
    >
      {q.isPending ? (
        <ListSkeleton rows={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data.mailboxes.length ? (
        <p className="text-[13px] text-muted-foreground">No mailbox added yet.</p>
      ) : (
        <ul className="grid gap-3">
          {q.data.mailboxes.map((mb) => (
            <MailboxRow key={mb.id} mb={mb} canManage={canManage} />
          ))}
        </ul>
      )}
      {canManage && <AddMailboxForm />}
    </StepCard>
  );
}

function MailboxRow({ mb, canManage }: { mb: MailboxStat; canManage: boolean }) {
  const owner = useSetMailboxOwner();
  const pause = usePauseMailbox();
  const test = useTestMailbox();
  const change = useChangeMailboxPassword();
  const remove = useRemoveMailbox();
  const stepUp = useStepUp();
  const [result, setResult] = React.useState<TestResult | null>(null);
  const [editing, setEditing] = React.useState(false);
  const [password, setPassword] = React.useState("");
  const [host, setHost] = React.useState(mb.imapHost ?? "");

  const savePassword = async () => {
    if (!(await stepUp({ action: `Change the login of ${mb.mailbox}`, detail: "This is a security event." }))) return;
    change.mutate(
      { id: mb.id, password, imapHost: host !== mb.imapHost ? host : undefined },
      {
        onSuccess: () => {
          toast.success("Login saved", { description: "Test it to make sure it works." });
          setPassword("");
          setEditing(false);
          setResult(null);
        },
        onError: failed("Couldn't save the login."),
      },
    );
  };

  const removeBox = async () => {
    if (!(await stepUp({ action: `Remove ${mb.mailbox}`, detail: "The password is erased. What was already counted stays. This is a security event." }))) return;
    remove.mutate(mb.id, { onSuccess: () => toast(`${mb.mailbox} removed`), onError: failed("Couldn't remove the mailbox.") });
  };

  return (
    <li className="grid gap-3 rounded-xl border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-mono text-[13px] font-semibold">{mb.mailbox}</p>
          <p className="text-[11.5px] text-muted-foreground">
            {mb.imapHost ? `${mb.imapHost} · TLS` : "Read-only IMAP"}
            {mb.lastSuccessAt ? ` · last read ${formatDateTime(mb.lastSuccessAt)}` : ""}
          </p>
          {mb.lastError && <p className="text-[11.5px] text-danger">{mb.lastError}</p>}
        </div>
        {mb.paused && <Badge tone="warning">Paused</Badge>}
      </div>
      <Field label="Used by">
        {canManage ? (
          <EmployeeSelect
            value={mb.ownerEmpId ?? ""}
            placeholder="Nobody linked (its work waits)"
            filter={(e) => e.role === "sales" || e.empId === mb.ownerEmpId}
            onChange={(empId) => owner.mutate({ id: mb.id, empId: empId || null }, { onSuccess: () => toast.success("Saved"), onError: failed("Couldn't change who uses it.") })}
          />
        ) : (
          <span className="font-mono text-[12.5px]">{mb.ownerEmpId ?? "Nobody"}</span>
        )}
      </Field>
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" loading={test.isPending} onClick={() => test.mutate(mb.id, { onSuccess: setResult, onError: failed("The test could not run.") })}>
            <Plug /> Test
          </Button>
          <Button size="sm" variant="ghost" onClick={() => pause.mutate({ id: mb.id, paused: !mb.paused }, { onError: failed("Couldn't change the mailbox.") })}>
            {mb.paused ? "Resume" : "Pause"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing((v) => !v)}>
            <KeyRound /> Change login
          </Button>
          <Button size="sm" variant="ghost" loading={remove.isPending} onClick={removeBox}>
            <Trash2 /> Remove
          </Button>
        </div>
      )}
      {editing && canManage && (
        <div className="grid gap-3 rounded-lg bg-muted/40 p-3 sm:grid-cols-2">
          <Field label="Mail server (IMAP)" htmlFor={`host-${mb.id}`}>
            <Input id={`host-${mb.id}`} value={host} onChange={(e) => setHost(e.target.value)} placeholder="imap.example.com" className="font-mono" />
          </Field>
          <Field label="New password" htmlFor={`pw-${mb.id}`}>
            <Input id={`pw-${mb.id}`} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Type the new mailbox password" />
          </Field>
          <Button size="sm" className="w-fit sm:col-span-2" disabled={password.length < 4} loading={change.isPending} onClick={savePassword}>
            Save login
          </Button>
        </div>
      )}
      {result && <TestOutcome result={result} />}
    </li>
  );
}

function AddMailboxForm() {
  const add = useAddMailbox();
  const stepUp = useStepUp();
  const [address, setAddress] = React.useState("");
  const [host, setHost] = React.useState("imap.hostinger.com");
  const [password, setPassword] = React.useState("");
  const [ownerEmpId, setOwner] = React.useState("");
  const ready = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address.trim()) && host.trim().includes(".") && password.length >= 4;

  const submit = async () => {
    if (!ready) return;
    if (!(await stepUp({ action: `Add the mailbox ${address.trim()}`, detail: "Its password is encrypted at once. This is a security event." }))) return;
    add.mutate(
      { address, imapHost: host, password, ownerEmpId: ownerEmpId || undefined },
      {
        onSuccess: () => {
          toast.success("Mailbox added", { description: "Test it, then turn the mailbox sync on." });
          setAddress("");
          setPassword("");
          setOwner("");
        },
        onError: failed("Couldn't add the mailbox."),
      },
    );
  };

  return (
    <form
      className="grid gap-3 rounded-xl border border-dashed border-border p-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="text-[13px] font-semibold sm:col-span-2">Add a mailbox</p>
      <Field label="Mailbox address" htmlFor="mb-address">
        <Input id="mb-address" type="email" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="name@company-domain.com" />
      </Field>
      <Field label="Mail server (IMAP)" htmlFor="mb-host" hint="A public server name. Always TLS on port 993.">
        <Input id="mb-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="imap.example.com" className="font-mono" />
      </Field>
      <Field label="Password" htmlFor="mb-password" hint="Never shown again.">
        <Input id="mb-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Type the mailbox password" />
      </Field>
      <Field label="Used by">
        <EmployeeSelect value={ownerEmpId} placeholder="Choose later" filter={(e) => e.role === "sales"} onChange={setOwner} />
      </Field>
      <Button type="submit" className="w-fit sm:col-span-2" disabled={!ready} loading={add.isPending}>
        <Plus /> Add mailbox
      </Button>
    </form>
  );
}

function ScheduleStep({ c, canManage }: { c: ToolConnection; canManage: boolean }) {
  const update = useUpdateConnection();
  const stepUp = useStepUp();
  const m = toolMeta(c.tool, c.displayName);
  const on = isOn(c);
  const canTurnOn = c.status !== "not_connected" && !!c.testedAt;

  const toggle = async (value: boolean) => {
    if (!value && !(await stepUp({ action: `Turn off ${m.name}`, detail: "Numbers from this tool stop updating. This is a security event." }))) return;
    update.mutate(
      { tool: c.tool, patch: { status: value ? "on" : "off" } },
      {
        onSuccess: () => toast.success(value ? `${m.name} is on` : `${m.name} is off`, { description: value ? `First sync within a few minutes, then every ${c.syncEveryMin} minutes.` : undefined }),
        onError: failed("Couldn't change the connection."),
      },
    );
  };

  return (
    <StepCard title="Schedule and turn on" description="A scheduled job asks the tool only for what changed, so it stays within the tool's limits. Nothing from before the day it is first turned on is read.">
      <Field label="Sync every">
        <SegmentedControl
          value={String(c.syncEveryMin) as "15" | "30"}
          onChange={(v) => canManage && update.mutate({ tool: c.tool, patch: { syncEveryMin: Number(v) as 15 | 30 } }, { onSuccess: () => toast.success(`Syncs every ${v} minutes`), onError: failed("Couldn't save the interval.") })}
          options={[
            { value: "15", label: "15 minutes", disabled: !canManage },
            { value: "30", label: "30 minutes", disabled: !canManage },
          ]}
          className="w-fit"
        />
      </Field>
      <label className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
        <span>
          <span className="block text-[13.5px] font-medium">Connection on</span>
          <span className="text-[12.5px] text-muted-foreground">
            {c.connectedBy ? `Connected by ${c.connectedBy}${c.connectedAt ? ` on ${formatDateTime(c.connectedAt)}` : ""}. ` : "Not turned on yet. "}
            Turning it off needs your password and code.
          </span>
        </span>
        <Switch checked={on} disabled={!canManage || (!on && !canTurnOn) || update.isPending} onCheckedChange={toggle} aria-label="Connection on" />
      </label>
      {!on && !canTurnOn && (
        <p className="text-[12.5px] text-muted-foreground">{c.tool === "mailboxes" ? "Add a mailbox and pass its test first." : "Save a key and pass the test first."}</p>
      )}
      {c.status === "paused" && canManage && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[12.5px]">
          <span>Paused: nothing is synced until it is resumed.</span>
          <Button size="sm" variant="outline" loading={update.isPending} onClick={() => update.mutate({ tool: c.tool, patch: { status: "on" } }, { onSuccess: () => toast.success(`${m.name} resumed`), onError: failed("Couldn't resume it.") })}>
            Resume
          </Button>
        </div>
      )}
      <Button asChild variant="outline" className="w-fit">
        <Link href="/integrations">Back to connection health</Link>
      </Button>
    </StepCard>
  );
}

/**
 * Option B: an added Apollo account is removed as a whole. The server erases its key, turns it off, closes its user links and
 * hides it; its synced history stays and its name is never used again. Needs "confirm again".
 */
function RemoveAccountCard({ c }: { c: ToolConnection }) {
  const router = useRouter();
  const remove = useRemoveConnection();
  const stepUp = useStepUp();
  const m = toolMeta(c.tool, c.displayName);

  const removeAccount = async () => {
    const ok = await stepUp({
      action: `Remove the ${m.name} account (${c.tool})`,
      detail: "Its key is erased, its user links are closed and it stops syncing. Work already counted stays. The name can't be used again. This is a security event.",
    });
    if (!ok) return;
    remove.mutate(c.tool, {
      onSuccess: () => {
        toast(`${m.name} removed`, { description: "Its history is kept. Work already counted is not changed." });
        router.push("/integrations");
      },
      onError: failed("Couldn't remove the account."),
    });
  };

  return (
    <section aria-labelledby="remove-account" className="mt-5 grid gap-3 rounded-xl border border-danger/35 bg-danger/5 p-4">
      <div>
        <h2 id="remove-account" className="text-[13.5px] font-semibold">
          Remove this Apollo account
        </h2>
        <p className="text-[12.5px] text-muted-foreground">
          For a team that no longer uses this Apollo account. Its key is erased and its users are unlinked; synced work and the audit log stay. The name {c.tool} can&apos;t be used again.
        </p>
      </div>
      <Button variant="outline" className="w-fit" loading={remove.isPending} onClick={removeAccount}>
        <Trash2 /> Remove account
      </Button>
    </section>
  );
}
