import { dec, ZERO, type Decimal } from '../common/money';
import { dayOf, dbDate } from '../common/pakistan-time';
import type { OutboxService } from '../events/outbox.service';
import type { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/** Why a reminder was skipped for a payment: these come back if the payment is taken back. */
export const ALREADY_PAID = 'Already paid';
export const PAYMENT_WAITS = 'A payment is recorded and waits for approval';

/** The reminders and emails still waiting for an invoice are not sent (paid or cancelled). */
export async function stopInvoiceFollowUps(tx: Tx, invoiceId: string, reason: string): Promise<void> {
  await tx.invoiceReminder.updateMany({ where: { invoiceId, status: 'scheduled' }, data: { status: 'skipped', reason } });
  await tx.billingCustomerEmail.updateMany({ where: { invoiceId, status: 'pending' }, data: { status: 'skipped', note: reason } });
}

/**
 * An invoice that a payment with no ledger entry has made fully paid (the manual workflow, where no approval ever follows):
 * "invoice paid" is sent once (commission is calculated from it) and its reminders stop. With ledger entries the billing
 * reader of `ledger.entry.posted` does the same once the entry is approved.
 */
export async function markInvoicePaid(tx: Tx, outbox: OutboxService, args: { invoiceId: string; paid: Decimal; paidOn: Date; now: Date; actorEmpId: string }): Promise<boolean> {
  const inv = await tx.invoice.findUnique({ where: { id: args.invoiceId } });
  if (!inv || inv.status !== 'issued' || inv.paidEventAt || args.paid.lt(dec(inv.total))) return false;
  const { count } = await tx.invoice.updateMany({ where: { id: inv.id, paidEventAt: null }, data: { paidEventAt: args.now } });
  if (!count) return false;
  const earlierPaid = await tx.invoice.count({ where: { partyId: inv.partyId, paidEventAt: { not: null }, id: { not: inv.id } } });
  await stopInvoiceFollowUps(tx, inv.id, ALREADY_PAID);
  await outbox.emit(
    { type: 'billing.invoice.paid', actor: args.actorEmpId, payload: { invoiceNumber: inv.number, paidOn: dayOf(args.paidOn), sourceDealNumber: inv.sourceDealNumber, firstForClient: earlierPaid === 0 } },
    tx,
  );
  return true;
}

/** A payment was taken back: an invoice that is open again forgets that it was paid, and the reminders still ahead return. */
export async function reopenInvoice(tx: Tx, args: { invoiceId: string; paid: Decimal | undefined; today: string }): Promise<boolean> {
  const inv = await tx.invoice.findUnique({ where: { id: args.invoiceId }, select: { id: true, total: true, status: true } });
  if (!inv || inv.status !== 'issued' || (args.paid ?? ZERO).gte(dec(inv.total))) return false;
  const { count: wasPaid } = await tx.invoice.updateMany({ where: { id: inv.id, paidEventAt: { not: null } }, data: { paidEventAt: null } });
  const { count: restored } = await tx.invoiceReminder.updateMany({
    where: { invoiceId: inv.id, status: 'skipped', reason: { in: [ALREADY_PAID, PAYMENT_WAITS] }, customerEmailId: null, scheduledFor: { gte: dbDate(args.today) } },
    data: { status: 'scheduled', reason: null },
  });
  return wasPaid > 0 || restored > 0;
}
