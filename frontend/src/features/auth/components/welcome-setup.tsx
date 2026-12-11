"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/controls";
import { isLive } from "@/lib/api/http";
import { authApi } from "../api";
import { POLICY_VERSION, TRACKING_NEVER, TRACKING_RECORDED } from "../policy";
import { AuthHeading } from "./auth-frame";
import { PolicyList } from "./first-login-wizard";
import { PasswordFields } from "./password-fields";

/**
 * Where the link in the welcome email lands (/reset-password?token=...&welcome=1). A new person chooses their password and
 * accepts the tracking policy; the password is saved only after both. Then they sign in with their Emp-ID.
 */
export function WelcomeSetupForm() {
  const router = useRouter();
  const [step, setStep] = React.useState<"password" | "policy">("password");
  const [pw, setPw] = React.useState<string | null>(null);
  const [accepted, setAccepted] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const onValid = React.useCallback((v: string | null) => setPw(v), []);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // Live: the one-time link in the email carries ?token=...
      const token = new URLSearchParams(window.location.search).get("token") ?? "";
      if (isLive("m2")) await authApi.resetPassword(token, pw!);
      else await authApi.changePassword(pw!);
      toast.success("Your password is set", { description: "Sign in with your Emp-ID and your new password." });
      router.push("/login");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save your password.");
    } finally {
      setBusy(false);
    }
  };

  if (step === "password")
    return (
      <>
        <AuthHeading title="Welcome to Aceva" description="Step 1 of 2: choose the password you will sign in with." />
        <PasswordFields empId="ACV-0000" onValid={onValid} />
        <Button size="lg" className="mt-6 w-full" disabled={!pw} onClick={() => setStep("policy")}>
          Continue
        </Button>
      </>
    );

  return (
    <>
      <AuthHeading title="What the system records" description="Step 2 of 2: read this once. You can see your own history any time under Activity." />
      <div className="grid gap-3">
        <PolicyList title="We record" items={TRACKING_RECORDED} good />
        <PolicyList title="We never record" items={TRACKING_NEVER} />
      </div>
      <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 text-[13px]">
        <Checkbox checked={accepted} onCheckedChange={(v) => setAccepted(v === true)} className="mt-0.5" />
        <span>I have read the tracking policy (version {POLICY_VERSION}) and accept it. Tracking data is confidential and used only for security and work review.</span>
      </label>
      <Button size="lg" className="mt-6 w-full" disabled={!accepted} loading={busy} onClick={save}>
        Set my password
      </Button>
      {error && (
        <p role="alert" className="mt-3 text-[13px] text-danger">
          {error} <Link href="/forgot-password" className="font-medium underline">Ask for a new link</Link>
        </p>
      )}
      <Button
        variant="ghost"
        className="mt-2 w-full"
        onClick={() => {
          setPw(null);
          setError(null);
          setStep("password");
        }}
      >
        Back
      </Button>
    </>
  );
}
