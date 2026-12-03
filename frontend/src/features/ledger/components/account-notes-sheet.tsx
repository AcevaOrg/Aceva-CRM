"use client";
import * as React from "react";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Money } from "@/components/shared/money";
import { NotesCard } from "@/components/shared/notes-card";
import { DetailList } from "@/components/shared/pickers";
import { useCan } from "@/lib/auth/viewer";
import { useAccounts, useSaveAccountNotes } from "../hooks";
import { GROUP_LABEL } from "../logic";

/**
 * One ledger account (a bank account is one too) with its Notes. Opened from the chart of accounts and from the bank account cards.
 * The account is read from the list again after a save, so the note shown is always the saved one. A bank account's note is its
 * ledger account's note, so it reads the same on both screens.
 */
export function AccountNotesSheet({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const accounts = useAccounts();
  const canEdit = useCan("finance.entry_create");
  const save = useSaveAccountNotes();
  const account = accounts.data?.find((a) => a.id === accountId);
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent size="lg">
        <SheetHeader>
          <SheetTitle>{account ? `${account.code} · ${account.name}` : "Account"}</SheetTitle>
          <SheetDescription>{account ? `${GROUP_LABEL[account.group]}${account.isBank ? " · Bank account" : ""}` : "Loading the account…"}</SheetDescription>
        </SheetHeader>
        <SheetBody className="grid content-start gap-6">
          {account && (
            <>
              <DetailList
                columns={2}
                items={[
                  ["Currency", account.currency],
                  ["Balance", <Money key="b" value={account.balance} exact className="font-semibold" />],
                  ...(account.bankName ? ([["Bank", account.bankName]] as [React.ReactNode, React.ReactNode][]) : []),
                ]}
              />
              <NotesCard
                value={account.notes}
                canEdit={canEdit}
                onSave={(notes) => save.mutateAsync({ accountId: account.id, notes })}
                placeholder="For example: Used for the monthly hosting card. Reviewed by the Director every quarter."
              />
            </>
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
