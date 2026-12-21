import type { Metadata } from "next";
import { Suspense } from "react";
import { DemoOnlyGate } from "@/components/shared/demo-only-gate";
import { InsightsScreen } from "@/features/analysis/components/insights-screen";
import { FINANCE_LIVE } from "@/features/finance/api";
import { InsightsTabs } from "@/features/finance/components/insights-tabs";
import { serverPartOn } from "@/lib/api/http";

export const metadata: Metadata = { title: "Insights" };

export default function InsightsPage() {
  // With the books on the server: the figures of the finalized statements, plus the ledger graphs when that part is on.
  if (FINANCE_LIVE) {
    return (
      <Suspense>
        <InsightsTabs ledger={serverPartOn(["m11"]) ? <InsightsScreen /> : undefined} />
      </Suspense>
    );
  }
  return (
    <DemoOnlyGate title="Insights" needs={["m11"]}>
      <InsightsScreen />
    </DemoOnlyGate>
  );
}
