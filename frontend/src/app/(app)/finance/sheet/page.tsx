import type { Metadata } from "next";
import { DemoOnlyGate } from "@/components/shared/demo-only-gate";
import { SheetScreen } from "@/features/analysis/components/sheet-screen";

export const metadata: Metadata = { title: "Spreadsheet" };

export default function SheetPage() {
  return (
    <DemoOnlyGate title="Spreadsheet" needs={["m11"]}>
      <SheetScreen />
    </DemoOnlyGate>
  );
}
