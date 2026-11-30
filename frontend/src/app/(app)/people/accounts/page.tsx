import type { Metadata } from "next";
import { AccountsScreen } from "@/features/people/components/accounts-screen";

export const metadata: Metadata = { title: "Employee accounts" };

export default function AccountsPage() {
  return <AccountsScreen />;
}
