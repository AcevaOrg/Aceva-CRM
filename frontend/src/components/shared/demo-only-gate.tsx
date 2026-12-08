"use client";
/**
 * For a page that has no server side in this code yet and keeps its data in the browser (see DEMO_ONLY_PARTS). In the
 * full demo it shows the page; once people sign in for real it says the page is not connected, instead of sample data.
 */
import * as React from "react";
import { Unplug } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { EmptyState } from "@/components/shared/states";
import { DEMO_ONLY_PARTS } from "@/lib/api/http";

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

export function DemoOnlyGate({ title, children }: { title: string; children: React.ReactNode }) {
  if (DEMO_ONLY_PARTS) return <>{children}</>;
  return (
    <>
      <PageHeader title={title} />
      <NotConnectedYet title={title} />
    </>
  );
}
