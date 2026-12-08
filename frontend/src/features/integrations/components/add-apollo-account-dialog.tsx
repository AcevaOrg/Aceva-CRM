"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { APOLLO_LABEL_MAX, APOLLO_TOOL_PREFIX, apolloLabelSchema, apolloTeamNameSchema } from "@aceva/contracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useStepUp } from "@/components/shared/dialogs";
import { createConfirmGuard } from "../confirm-guard";
import { useAddApolloAccount } from "../hooks";

const firstIssue = (r: { success: boolean; error?: { issues: { message: string }[] } }) => (r.success ? undefined : r.error?.issues[0]?.message);

/**
 * Option B: add another Apollo account, one per sales team. The name follows the same rule as the server
 * ("apollo-" + 2 to 20 lower-case letters, digits and single hyphens), and can't be changed or reused later.
 * The account starts with no key and turned off; the key is saved on the next screen, on the server only.
 */
export function AddApolloAccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const add = useAddApolloAccount();
  const stepUp = useStepUp();
  const [label, setLabel] = React.useState("");
  const [team, setTeam] = React.useState("");
  const [touched, setTouched] = React.useState(false);
  // Escape or a click meant for the step-up must not close this form underneath it (see confirm-guard.ts).
  const [guard] = React.useState(createConfirmGuard);
  React.useEffect(() => {
    guard.setOpen(open);
    return () => guard.setOpen(false);
  }, [guard, open]);
  const labelError = firstIssue(apolloLabelSchema.safeParse(label));
  const teamError = firstIssue(apolloTeamNameSchema.safeParse(team));
  const ready = !labelError && !teamError;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!ready) return;
    const name = `${APOLLO_TOOL_PREFIX}${label.trim()}`;
    const confirmed = await guard.confirm(() => stepUp({ action: `Add the Apollo account ${name}`, detail: "A new Apollo connection for this team. This is a security event." }));
    if (!confirmed) return;
    // mutateAsync: the message and the key step follow a created account even if this form has closed meanwhile.
    const c = await add.mutateAsync({ label: label.trim(), displayName: team.trim() }).catch((err: unknown) => {
      toast.error(err instanceof Error ? err.message : "Couldn't add the account.");
      return null;
    });
    if (!c) return;
    toast.success(`${c.label ?? name} added`, { description: "It is off and has no key yet. Save its master key next." });
    onOpenChange(false);
    router.push(`/integrations/${encodeURIComponent(c.tool)}?step=key`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" onEscapeKeyDown={guard.keepOpen} onInteractOutside={guard.keepOpen}>
        <form onSubmit={submit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Add Apollo account</DialogTitle>
            <DialogDescription>For a sales team with its own Apollo account. It starts turned off with no key; nothing is read until it is tested and turned on.</DialogDescription>
          </DialogHeader>
          <Field
            label="Account name"
            htmlFor="apollo-label"
            required
            error={touched || label ? labelError : undefined}
            hint={`Saved as ${APOLLO_TOOL_PREFIX}${label.trim() || "<name>"}. Lowercase letters, digits and single hyphens, up to ${APOLLO_LABEL_MAX}. It can't be changed or used again.`}
          >
            <div className="flex items-center rounded-lg border border-input focus-within:ring-2 focus-within:ring-ring">
              <span className="pl-3 font-mono text-[13px] text-muted-foreground" aria-hidden>
                {APOLLO_TOOL_PREFIX}
              </span>
              <Input
                id="apollo-label"
                value={label}
                onChange={(e) => setLabel(e.target.value.toLowerCase())}
                autoComplete="off"
                spellCheck={false}
                maxLength={APOLLO_LABEL_MAX + 2}
                placeholder="sara"
                className="border-0 pl-0.5 font-mono shadow-none focus-visible:ring-0"
                aria-invalid={!!(touched || label) && !!labelError}
                aria-describedby={(touched || label) && labelError ? "apollo-label-error" : undefined}
              />
            </div>
          </Field>
          <Field label="Team name" htmlFor="apollo-team" required error={touched || team ? teamError : undefined} hint="Shown on the card and in alerts, for example Team Sara.">
            <Input
              id="apollo-team"
              value={team}
              onChange={(e) => setTeam(e.target.value)}
              autoComplete="off"
              maxLength={60}
              placeholder="Team Sara"
              aria-invalid={!!(touched || team) && !!teamError}
              aria-describedby={(touched || team) && teamError ? "apollo-team-error" : undefined}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={add.isPending} disabled={touched && !ready}>
              <Plus /> Add account
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
