"use client";
/**
 * "Security and records" in LIVE mode: the sign-in rules, how long records are kept, and backups.
 *
 * The sign-in rules are fixed in the server (backend/src/auth: password.service, auth.service, session/session-limits),
 * so they are shown here, not edited. Message and file retention is the same setting as under Messages > Channels. The
 * app has no backup feature of its own, and the page says so instead of showing made-up copies.
 */
import * as React from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useTwoFactorStatus } from "@/features/auth/hooks";
import { RetentionCard } from "@/features/comms/components/channels-admin-screen";
import { useCan } from "@/lib/auth/viewer";
import { SettingRow } from "./settings-sections-work";

function Facts({ items }: { items: [string, string][] }) {
  return (
    <>
      {items.map(([label, value]) => (
        <SettingRow key={label} label={label}>
          <p className="text-[13px]">{value}</p>
        </SettingRow>
      ))}
    </>
  );
}

export function LiveSecuritySection() {
  const twoStep = useTwoFactorStatus().data;
  return (
    <Card>
      <CardContent className="grid gap-4 pt-5">
        <Facts
          items={[
            ["Password length", "At least 10 characters"],
            ["Old passwords", "The last 3 can't be used again"],
            ["Wrong passwords", "5 wrong tries lock the account until a manager above the person, or HR, unlocks it"],
            ["Signed out when not used", "After 30 min, or 10 min on finance pages"],
            ["Longest sign-in", "12 h, and everyone is signed out at 2 AM"],
            ["“Forgot password” link", "Works once, for 15 min"],
            ["Important changes", "The app asks for your password again. If it is correct, you carry on"],
            ["Two-step login", !twoStep ? "…" : twoStep.available === false ? "Off. Your password is enough" : "On: a code from an authenticator app is also asked"],
          ]}
        />
        <p className="text-[12px] text-muted-foreground">These rules are built into the app, so they can&apos;t be changed on this page.</p>
      </CardContent>
    </Card>
  );
}

export function LiveRetentionSection() {
  // The same people who run Messages set these (the Director and the CTO).
  const canSet = useCan("comms.admin");
  return (
    <div className="grid gap-5">
      {canSet ? <RetentionCard className="" /> : <p className="text-[13px] text-muted-foreground">The Director or the CTO sets how long messages and files are kept.</p>}
      <Card>
        <CardHeader>
          <CardTitle>Everything else</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <Facts
            items={[
              ["Activity records", "Kept. Nobody can change or delete them"],
              ["Accounting entries", "Kept. A mistake is fixed with a new entry that reverses it"],
              ["Quiet sales leads", "Archived after the number of months set under Sales targets and rules"],
            ]}
          />
        </CardContent>
      </Card>
    </div>
  );
}

export function LiveBackupsSection() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>This app does not make backups itself</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <Facts
          items={[
            ["Your data (people, tasks, accounts)", "It is in your Supabase database. Supabase makes daily backups only on its paid plans. Check yours in Supabase under Database, then Backups"],
            ["Uploaded files (documents, photos)", "They are on your server, not in the database, so they need their own backup"],
          ]}
        />
      </CardContent>
    </Card>
  );
}
