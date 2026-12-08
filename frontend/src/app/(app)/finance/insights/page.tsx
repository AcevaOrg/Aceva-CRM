import type { Metadata } from "next";
import { DemoOnlyGate } from "@/components/shared/demo-only-gate";
import { InsightsScreen } from "@/features/analysis/components/insights-screen";

export const metadata: Metadata = { title: "Insights" };

export default function InsightsPage() {
  return (
    <DemoOnlyGate title="Insights">
      <InsightsScreen />
    </DemoOnlyGate>
  );
}
