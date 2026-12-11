"use client";
import * as React from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { isLive } from "@/lib/api/http";
import { livePeopleApi } from "../live-api";
import { ArrowLeft, ArrowRight, Check, MailCheck, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/controls";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/layout/page-header";
import { RequireAccess } from "@/components/shared/can";
import { LevelMark } from "@/components/shared/level-mark";
import { Money } from "@/components/shared/money";
import { DetailList, EmployeeSelect } from "@/components/shared/pickers";
import { REPORTS_TO_HINT, reportsToLevel } from "@/features/access/logic";
import { useLookup } from "@/hooks/use-directory";
import { LEVEL_LABEL, ROLE_LABEL } from "@/lib/auth/permissions";
import { useCan, useViewer } from "@/lib/auth/viewer";
import { formatDate, pkCalendarDay } from "@/lib/dates";
import { maskTail } from "@/lib/format";
import { cn } from "@/lib/utils";
import { roleFor, type Level } from "@/types";
import { useCreateEmployee } from "../hooks";
import { capacityFor, hireLevels, suggestEmail, TYPE_LABEL } from "../logic";

const schema = z.object({
  name: z.string().trim().min(3, "Enter the full name."),
  designation: z.string().trim().min(2, "Enter a designation."),
  departmentId: z.string().min(1, "Choose a department."),
  officeId: z.string().min(1, "Choose an office."),
  officialEmail: z.string().trim().email("Enter a valid email."),
  level: z.number().int().min(2).max(5),
  reportsTo: z.string().min(1, "Choose who they report to."),
  joiningDate: z.string().min(1, "Choose a date."),
  type: z.enum(["full_time", "part_time", "intern"]),
  addPay: z.boolean(),
  baseSalary: z.number().optional(),
  allowanceName: z.string().optional(),
  allowanceAmount: z.number().optional(),
  bankName: z.string().optional(),
  accountNumber: z.string().optional(),
});
type Values = z.infer<typeof schema>;

const STEPS = ["Basic", "Job", "Pay", "Review"] as const;
const STEP_FIELDS: (keyof Values)[][] = [
  ["name", "designation", "departmentId", "officeId", "officialEmail"],
  ["level", "reportsTo", "joiningDate", "type"],
  ["baseSalary", "bankName", "accountNumber"],
  [],
];

/** /people/new: 4-step onboarding (spec §9.3). */
export function OnboardingWizard() {
  return (
    <RequireAccess permission="people.manage">
      <PageHeader zone="work" eyebrow="People" title="Add an employee" description="The system creates the Emp-ID and emails a welcome message with a temporary password." back={{ href: "/people", label: "People" }} seal="confidential" />
      <Wizard />
    </RequireAccess>
  );
}

function Wizard() {
  const lookup = useLookup();
  const viewer = useViewer();
  const canPay = useCan("people.manage_pay");
  const canAuthorize = useCan("org.manage");
  const create = useCreateEmployee();
  // You can only add people below your own level, into a department that fits their level (spec §2.1).
  const myLevel: Level = viewer?.employee.level ?? 5;
  const departments = lookup.departments.filter((d) => hireLevels(myLevel, d.id).length > 0);
  /** The one person each level reports to in the fixed structure (Development → CTO; CTO, Sales and Finance → Director). */
  const bossesFor = (l: Level) => lookup.employees.filter((e) => e.status !== "left" && e.level === reportsToLevel(l));
  const [step, setStep] = React.useState(0);
  const [done, setDone] = React.useState<{ empId: string; email: string; name: string; payPending: boolean; emailSent: boolean; pending: boolean } | null>(null);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "", designation: "", departmentId: "", officeId: "", officialEmail: "", level: 5, reportsTo: "", joiningDate: pkCalendarDay(), type: "full_time",
      addPay: canPay, bankName: "", accountNumber: "", allowanceName: "Internet",
    },
  });
  const { register, watch, setValue, formState } = form;
  const errors = formState.errors;
  const v = watch();

  /** Picking a level picks its manager too when there is only one person at the level above. */
  const applyLevel = (l: Level) => {
    setValue("level", l);
    const bosses = bossesFor(l);
    setValue("reportsTo", bosses.length === 1 ? bosses[0].empId : "");
  };
  const applyDepartment = (depId: string) => {
    const levels = hireLevels(myLevel, depId);
    if (levels.length) applyLevel(levels[levels.length - 1]);
  };

  // Suggest the official email from the name until the user edits it.
  const emailTouched = React.useRef(false);
  React.useEffect(() => {
    if (!emailTouched.current) setValue("officialEmail", suggestEmail(v.name, lookup.employees.map((e) => e.officialEmail)));
  }, [v.name, lookup.employees, setValue]);

  const next = async () => {
    if (step === 2 && v.addPay) {
      const missing: [keyof Values, string][] = [];
      if (!v.baseSalary || v.baseSalary <= 0) missing.push(["baseSalary", "Enter the monthly base salary."]);
      if (!v.bankName?.trim()) missing.push(["bankName", "Enter the bank."]);
      if (!v.accountNumber || v.accountNumber.trim().length < 8) missing.push(["accountNumber", "Enter the account number."]);
      missing.forEach(([k, message]) => form.setError(k, { message }));
      if (missing.length) return;
    } else if (!(await form.trigger(STEP_FIELDS[step]))) return;
    setStep((s) => s + 1);
  };

  const submit = form.handleSubmit(async (values) => {
    try {
      const res = await create.mutateAsync({
        name: values.name,
        designation: values.designation,
        departmentId: values.departmentId,
        officeId: values.officeId,
        officialEmail: values.officialEmail,
        level: values.level as Level,
        reportsTo: values.reportsTo,
        joiningDate: new Date(`${values.joiningDate}T09:00`).toISOString(),
        type: values.type,
        pay: values.addPay && values.baseSalary
          ? { baseSalary: values.baseSalary, allowanceName: values.allowanceName || undefined, allowanceAmount: values.allowanceAmount || undefined, bankName: values.bankName ?? "", accountNumber: values.accountNumber ?? "" }
          : undefined,
      });
      setDone({ empId: res.empId, email: values.officialEmail, name: values.name, payPending: res.payPending, emailSent: (res as { welcomeEmailSent?: boolean }).welcomeEmailSent !== false, pending: (res as { status?: string }).status === "pending_approval" });
      toast.success((res as { status?: string }).status === "pending_approval" ? "Hire sent for approval" : `${res.empId} created`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't create the employee.");
    }
  });

  if (done) {
    return (
      <Card className="mx-auto max-w-xl">
        <CardContent className="grid justify-items-center gap-3 py-10 text-center">
          <span className="grid size-14 place-content-center rounded-2xl bg-success/12 text-success">
            <MailCheck className="size-7" />
          </span>
          {done.pending ? <p className="text-xl font-semibold tracking-tight">Hire sent for approval</p> : <p className="text-xl font-semibold tracking-tight">Emp-ID <span className="font-mono">{done.empId}</span> created</p>}
          <p className="max-w-md text-[13.5px] text-muted-foreground">
            {done.pending ? "No account exists yet. Once approved, the welcome email goes to" : done.emailSent ? "A welcome email with a temporary password was sent to" : "The welcome email with the temporary password is meant for"} <span className="font-medium text-foreground">{done.email}</span>. {done.name.split(" ")[0]} sets a new password and accepts the tracking policy at first login.
          </p>
          {done.pending && (
            <p className="max-w-md text-[13.5px] text-muted-foreground">
              The Director must authorize the level and reporting line. The Emp-ID is generated, the account is created and the welcome email with the temporary password is sent only after the Director approves.
            </p>
          )}
          {!done.pending && !done.emailSent && (
            <p className="rounded-lg bg-warning/12 px-3 py-2 text-[12.5px]">
              The welcome email could not be sent. The employee is created.{" "}
              <button
                type="button"
                className="font-medium underline"
                onClick={() => livePeopleApi.resendWelcome(done.empId).then((r) => (r.welcomeEmailSent ? (toast.success("Welcome email sent"), setDone({ ...done, emailSent: true })) : toast.error("Still could not send it."))).catch((e) => toast.error(e instanceof Error ? e.message : "Couldn't resend."))}
              >
                Send it again
              </button>
            </p>
          )}
          {done.payPending && <p className="rounded-lg bg-warning/12 px-3 py-2 text-[12.5px]">Pay details are still missing. The Director adds them on the profile&apos;s Pay tab.</p>}
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            <Button asChild>
              <Link href={done.pending ? "/people" : `/people/${done.empId}`}>{done.pending ? "Back to People" : "Open profile"}</Link>
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                form.reset();
                emailTouched.current = false;
                setStep(0);
                setDone(null);
              }}
            >
              <UserPlus /> Add another
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const level = v.level as Level;

  return (
    <div className="mx-auto grid max-w-3xl gap-6">
      <ol className="flex items-center gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} className="flex flex-1 items-center gap-2">
            <span className={cn("grid size-7 shrink-0 place-content-center rounded-full text-[12px] font-bold", i < step ? "bg-success text-white" : i === step ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
              {i < step ? <Check className="size-4" strokeWidth={3} /> : i + 1}
            </span>
            <span className={cn("hidden truncate text-[13px] font-medium sm:inline", i === step ? "text-foreground" : "text-muted-foreground")}>{s}</span>
            {i < STEPS.length - 1 && <span className="h-px flex-1 bg-border" />}
          </li>
        ))}
      </ol>

      <Card>
        <CardContent className="pt-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (step < 3) next();
              else submit();
            }}
          >
            {step === 0 && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Full name" htmlFor="o-name" error={errors.name?.message} required>
                  <Input id="o-name" autoFocus placeholder="For example: Sara Example" {...register("name")} />
                </Field>
                <Field label="Designation" htmlFor="o-des" error={errors.designation?.message} required>
                  <Input id="o-des" placeholder="Software Developer" {...register("designation")} />
                </Field>
                <Field label="Department" htmlFor="o-dep" error={errors.departmentId?.message} required>
                  <NativeSelect id="o-dep" {...register("departmentId", { onChange: (ev) => applyDepartment(ev.target.value) })}>
                    <option value="">Choose a department</option>
                    {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </NativeSelect>
                </Field>
                <Field label="Office" htmlFor="o-off" error={errors.officeId?.message} required>
                  <NativeSelect id="o-off" {...register("officeId")}>
                    <option value="">Choose an office</option>
                    {lookup.offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </NativeSelect>
                </Field>
                <Field label="Email" htmlFor="o-mail" error={errors.officialEmail?.message} hint="A company or personal email. A company address is suggested from the name; replace it if needed. The welcome email goes here." required className="sm:col-span-2">
                  <Input id="o-mail" placeholder="name@example.com" {...register("officialEmail", { onChange: () => (emailTouched.current = true) })} />
                </Field>
                <p className="text-[12.5px] text-muted-foreground sm:col-span-2">The Emp-ID is assigned on save, in order (for example ACV-0015). It never changes and is never reused.</p>
              </div>
            )}

            {step === 1 && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Level" htmlFor="o-level" required hint={`Role: ${ROLE_LABEL[roleFor(level, v.departmentId)]}. Levels that fit ${lookup.department(v.departmentId)?.name ?? "the department"}.`}>
                  <NativeSelect id="o-level" {...register("level", { valueAsNumber: true, onChange: (ev) => applyLevel(Number(ev.target.value) as Level) })}>
                    {hireLevels(myLevel, v.departmentId).map((l) => <option key={l} value={l}>Level {l} · {LEVEL_LABEL[l]}</option>)}
                  </NativeSelect>
                </Field>
                <Field label="Reports to" htmlFor="o-boss" error={errors.reportsTo?.message} required hint={REPORTS_TO_HINT[level]}>
                  <EmployeeSelect id="o-boss" value={v.reportsTo} onChange={(x) => setValue("reportsTo", x, { shouldValidate: true })} filter={(e) => e.level === reportsToLevel(level)} invalid={!!errors.reportsTo} />
                </Field>
                <Field label="Joining date" htmlFor="o-join" error={errors.joiningDate?.message} required>
                  <Input id="o-join" type="date" {...register("joiningDate")} />
                </Field>
                <Field label="Type" htmlFor="o-type" hint={`Weekly capacity: ${capacityFor(v.type)} hours.`}>
                  <NativeSelect id="o-type" {...register("type")}>
                    {Object.entries(TYPE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </NativeSelect>
                </Field>
              </div>
            )}

            {step === 2 &&
              (canPay ? (
                <div className="grid gap-4">
                  <label className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" className="size-4 accent-[var(--primary)]" {...register("addPay")} /> Add pay details now
                  </label>
                  {v.addPay && (
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label="Base salary (PKR / month)" htmlFor="o-base" error={errors.baseSalary?.message} required>
                        <Input id="o-base" type="number" className="font-mono" placeholder="85000" {...register("baseSalary", { setValueAs: (x) => (x === "" ? undefined : Number(x)) })} />
                      </Field>
                      <div className="grid grid-cols-[1fr_8rem] gap-2">
                        <Field label="Allowance" htmlFor="o-alw">
                          <Input id="o-alw" placeholder="For example: Fuel" {...register("allowanceName")} />
                        </Field>
                        <Field label="Amount" htmlFor="o-alwa">
                          <Input id="o-alwa" type="number" className="font-mono" placeholder="5000" {...register("allowanceAmount", { setValueAs: (x) => (x === "" ? undefined : Number(x)) })} />
                        </Field>
                      </div>
                      <Field label="Bank" htmlFor="o-bank" error={errors.bankName?.message} required>
                        <Input id="o-bank" placeholder="For example: Example Bank" {...register("bankName")} />
                      </Field>
                      <Field label="Account number" htmlFor="o-acc" error={errors.accountNumber?.message} required>
                        <Input id="o-acc" className="font-mono" placeholder="PK00EXAM0000123456789012" {...register("accountNumber")} />
                      </Field>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-border bg-muted/40 p-5 text-[13.5px]">
                  <p className="font-medium">Pay details are added by the Director.</p>
                  <p className="mt-1 text-muted-foreground">You can finish onboarding now. The Director will see “Pay details missing” on the profile and add them before the next payroll run.</p>
                </div>
              ))}

            {step === 3 && (
              <div className="grid gap-6">
                <DetailList
                  columns={2}
                  items={[
                    ["Name", v.name],
                    ["Designation", v.designation],
                    ["Department", lookup.department(v.departmentId)?.name],
                    ["Office", lookup.office(v.officeId)?.name],
                    ["Email", v.officialEmail],
                    ["Level", <LevelMark key="l" level={level} showLabel />],
                    ["Reports to", lookup.employee(v.reportsTo)?.name],
                    ["Joining date", formatDate(`${v.joiningDate}T09:00`)],
                    ["Type", `${TYPE_LABEL[v.type]} · ${capacityFor(v.type)} h / week`],
                    ["Pay", v.addPay && v.baseSalary ? <span key="p"><Money value={v.baseSalary} /> · {v.bankName} {v.accountNumber ? maskTail(v.accountNumber) : ""}</span> : "Added later by the Director"],
                    ["Emp-ID", <span key="e" className="text-muted-foreground">Assigned on save</span>],
                  ]}
                />
                <p className="rounded-lg bg-muted px-3 py-2 text-[12.5px] text-muted-foreground">On save: the Emp-ID is created, a welcome email with a temporary password is sent, and the change is saved in the audit log.</p>
              </div>
            )}

            <div className="mt-6 flex items-center justify-between gap-2 border-t border-border pt-4">
              <Button type="button" variant="ghost" onClick={() => setStep((s) => s - 1)} disabled={step === 0}>
                <ArrowLeft /> Back
              </Button>
              {step < 3 ? (
                <Button type="submit">
                  Continue <ArrowRight />
                </Button>
              ) : (
                <Button type="submit" loading={create.isPending}>
                  <UserPlus /> {isLive("m3") && !canAuthorize ? "Send for approval" : "Create employee"}
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
