import type { Metadata } from "next";
import { Suspense } from "react";
import { DemoOnlyGate } from "@/components/shared/demo-only-gate";
import { ListSkeleton } from "@/components/shared/states";
import { FINANCE_LIVE } from "@/features/finance/api";
import { FinanceStatementsScreen } from "@/features/finance/components/finance-statements-screen";
import { StatementsScreen } from "@/features/statements/components/statements-screen";

export const metadata: Metadata = { title: "Financial statements" };

export default function StatementsPage() {
  // With the server, only the statements the finance person prepares by hand.
  if (FINANCE_LIVE) {
    return (
      <Suspense fallback={<ListSkeleton rows={8} />}>
        <FinanceStatementsScreen />
      </Suspense>
    );
  }
  return (
    <DemoOnlyGate title="Financial statements" needs={["m10"]}>
      <StatementsScreen />
    </DemoOnlyGate>
  );
}
