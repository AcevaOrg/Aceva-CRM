"use client";
/** The insights page: the finalized statements first, and the graphs drawn from the ledger when that part is switched on. */
import * as React from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useUrlState } from "@/hooks/use-url-state";
import { InsightsDashboard } from "./insights-dashboard";

type Tab = "statements" | "books";

export function InsightsTabs({ ledger }: { ledger?: React.ReactNode }) {
  const [tab, setTab] = useUrlState<Tab>("tab", "statements");
  if (!ledger) return <InsightsDashboard />;
  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
      <TabsList>
        <TabsTrigger value="statements">From statements</TabsTrigger>
        <TabsTrigger value="books">From the books</TabsTrigger>
      </TabsList>
      <TabsContent value="statements">
        <InsightsDashboard />
      </TabsContent>
      <TabsContent value="books">{ledger}</TabsContent>
    </Tabs>
  );
}
