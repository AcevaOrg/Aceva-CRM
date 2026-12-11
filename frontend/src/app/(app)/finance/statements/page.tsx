import type { Metadata } from "next";
import { DemoOnlyGate } from "@/components/shared/demo-only-gate";
import { StatementsScreen } from "@/features/statements/components/statements-screen";

export const metadata: Metadata = { title: "Financial statements" };

export default function StatementsPage() {
  return (
    <DemoOnlyGate title="Financial statements" needs={["m10"]}>
      <StatementsScreen />
    </DemoOnlyGate>
  );
}
