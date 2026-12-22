import type { Metadata } from "next";
import { Suspense } from "react";
import { DemoOnlyGate } from "@/components/shared/demo-only-gate";
import { ListSkeleton } from "@/components/shared/states";
import { FINANCE_LIVE } from "@/features/finance/api";
import { FinanceStatementsScreen } from "@/features/finance/components/finance-statements-screen";
import { StatementsScreen } from "@/features/statements/components/statements-screen";
import { serverPartOn } from "@/lib/api/http";

export const metadata: Metadata = { title: "Financial statements" };

export default function StatementsPage() {
  // With the server, the statements the finance person prepares by hand; those worked out from the books are a tab beside them.
  if (FINANCE_LIVE) {
    return (
      <Suspense fallback={<ListSkeleton rows={8} />}>
        <FinanceStatementsScreen books={serverPartOn(["m10"]) ? <StatementsScreen /> : undefined} />
      </Suspense>
    );
  }
  return (
    <DemoOnlyGate title="Financial statements" needs={["m10"]}>
      <StatementsScreen />
    </DemoOnlyGate>
  );
}
