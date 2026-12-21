import type { Metadata } from "next";
import { DailyRecordsScreen } from "@/features/finance/components/daily-records-screen";

export const metadata: Metadata = { title: "Daily records" };

export default function Page() {
  return <DailyRecordsScreen />;
}
