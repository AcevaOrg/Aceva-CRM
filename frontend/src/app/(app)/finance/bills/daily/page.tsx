import type { Metadata } from "next";
import { DailyExpensesScreen } from "@/features/ledger/components/daily-expenses-screen";

export const metadata: Metadata = { title: "Daily expenses" };

export default function Page() {
  return <DailyExpensesScreen />;
}
