import type { Metadata } from "next";
import { LedgerBookScreen } from "@/features/finance/components/ledger-book-screen";
import { JournalListScreen } from "@/features/ledger/components/journal-list-screen";
import { isLive } from "@/lib/api/http";

export const metadata: Metadata = { title: "General ledger" };

export default function LedgerPage() {
  // Connected to the server: the ledger in book form. The demo keeps its entry list.
  return isLive("m9") ? <LedgerBookScreen /> : <JournalListScreen />;
}
