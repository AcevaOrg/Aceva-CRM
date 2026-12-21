import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DailyExpensesScreen } from "@/features/ledger/components/daily-expenses-screen";
import { isLive } from "@/lib/api/http";

export const metadata: Metadata = { title: "Daily expenses" };

export default function Page() {
  // Connected to the server, daily expenses are part of Daily records; the demo keeps its own screen.
  if (isLive("m9")) redirect("/finance/daily-records");
  return <DailyExpensesScreen />;
}
