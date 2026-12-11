"use client";
/**
 * For a page whose server part can be switched off (see serverPartOn). In the full demo and with the part switched on it
 * shows the page; with the real sign-in and the part off it says the page is not connected, instead of sample data.
 */
import * as React from "react";
import { Unplug } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { EmptyState } from "@/components/shared/states";
import { serverPartOn } from "@/lib/api/http";

export function NotConnectedYet({ title, compact }: { title: string; compact?: boolean }) {
  return (
    <EmptyState
      compact={compact}
      icon={<Unplug />}
      title={`${title} is not connected to the server yet`}
      description="It will show real records once it is connected. Until then it stays empty, so no sample data is shown and nothing here is saved."
    />
  );
}

export function DemoOnlyGate({ title, needs, children }: { title: string; needs: string[]; children: React.ReactNode }) {
  if (serverPartOn(needs)) return <>{children}</>;
  return (
    <>
      <PageHeader title={title} />
      <NotConnectedYet title={title} />
    </>
  );
}
