import type { Metadata } from "next";
import { DemoOnlyGate } from "@/components/shared/demo-only-gate";
import { AuditScreen } from "@/features/system/components/audit-screen";

export const metadata: Metadata = { title: "Audit log" };

export default function AuditPage() {
  return (
    <DemoOnlyGate title="Audit log" needs={["m12", "m12a"]}>
      <AuditScreen />
    </DemoOnlyGate>
  );
}
