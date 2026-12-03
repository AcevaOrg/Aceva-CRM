"use client";
import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { Currency } from "@/types";
import { useCreateParty, useCreateProject } from "../hooks";
import { partyProblem, projectCodeProblem, suggestProjectCode } from "../quick-add-logic";
import type { FinanceProject, Party } from "../types";

/**
 * The small forms behind "+ Add new…" in the finance dropdowns. They create the real record (the same one the Clients and
 * vendors screen creates), wait until the lists show it, and hand it back so the form can select it. More details (country,
 * terms, notes) are added later on the record's own screen.
 */

function messageOf(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function QuickAddPartyDialog({ kind, onCreated, onClose }: { kind: Party["kind"]; onCreated: (party: Party) => void; onClose: () => void }) {
  const create = useCreateParty();
  const qc = useQueryClient();
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [currency, setCurrency] = React.useState<Currency>("PKR");
  const [busy, setBusy] = React.useState(false);
  const problem = partyProblem(name, email);
  const label = kind === "client" ? "client" : "vendor";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem) return;
    setBusy(true);
    try {
      const party = await create.mutateAsync({ kind, name: name.trim(), email: email.trim() || undefined, country: "Pakistan", currency });
      await qc.invalidateQueries({ queryKey: ["ledger", "parties"] }); // the lists show it before it is selected
      toast.success(`${party.name} added`, { description: `It is selected now. Add more details later under Clients and vendors.` });
      onCreated(party);
      onClose();
    } catch (err) {
      toast.error(messageOf(err, `Couldn't add the ${label}.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a {label}</DialogTitle>
          <DialogDescription>It is saved as a real {label} and selected for this form.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => void submit(e)}>
          <Field label="Name" htmlFor="qa-party-name" required>
            <Input id="qa-party-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "client" ? "For example: Example Technologies" : "For example: Example Hosting Services"} />
          </Field>
          <Field label="Billing email" htmlFor="qa-party-email" hint="Optional." error={email.trim() && problem ? problem : undefined}>
            <Input id="qa-party-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="accounts@example.com" />
          </Field>
          <Field label="Currency">
            <SegmentedControl value={currency} onChange={setCurrency} options={[{ value: "PKR", label: "PKR" }, { value: "USD", label: "USD" }]} ariaLabel="Currency" />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!!problem} loading={busy}>
              Add {label}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** `selectsIt` is false when the dialog is not filling in a dropdown (the Projects tab): the message then does not say "selected". */
export function QuickAddProjectDialog({ onCreated, onClose, selectsIt = true }: { onCreated: (project: FinanceProject) => void; onClose: () => void; selectsIt?: boolean }) {
  const create = useCreateProject();
  const qc = useQueryClient();
  const [name, setName] = React.useState("");
  const [code, setCode] = React.useState("");
  const [codeTouched, setCodeTouched] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const shownCode = codeTouched ? code : suggestProjectCode(name);
  const codeError = projectCodeProblem(shownCode);
  const nameOk = name.trim().length >= 2;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nameOk || codeError) return;
    setBusy(true);
    try {
      const project = await create.mutateAsync({ code: shownCode.trim(), name: name.trim() });
      await qc.invalidateQueries({ queryKey: ["ledger", "projects"] });
      toast.success(`${name.trim()} added`, selectsIt ? { description: "It is selected now." } : undefined);
      onCreated(project);
      onClose();
    } catch (err) {
      toast.error(messageOf(err, "Couldn't add the project."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a project</DialogTitle>
          <DialogDescription>Entries and invoices can be tagged with it, and profit is shown by project.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => void submit(e)}>
          <Field label="Project name" htmlFor="qa-project-name" required>
            <Input id="qa-project-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Acme website redesign" />
          </Field>
          <Field label="Short code" htmlFor="qa-project-code" hint="Made from the name; change it if you like." error={name.trim() && codeError ? codeError : undefined}>
            <Input
              id="qa-project-code"
              className="font-mono"
              value={shownCode}
              onChange={(e) => {
                setCodeTouched(true);
                setCode(e.target.value.toUpperCase());
              }}
              placeholder="ACME-WEB"
              maxLength={20}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!nameOk || !!codeError} loading={busy}>
              Add project
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
