import type { Metadata } from "next";
import { FINANCE_LIVE } from "@/features/finance/api";
import { BillsScreen as ServerBillsScreen } from "@/features/finance/components/bills-screen";
import { BillsScreen as DemoBillsScreen } from "@/features/ledger/components/bills-screen";

export const metadata: Metadata = { title: "Bills" };

export default function Page() {
  return FINANCE_LIVE ? <ServerBillsScreen /> : <DemoBillsScreen />;
}
