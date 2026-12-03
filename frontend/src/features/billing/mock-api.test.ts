import { beforeEach, describe, expect, it, vi } from "vitest";
import { billingApi, invoicesTable } from "./api";
import type { InvoiceStatus, NewInvoiceInput } from "./types";

/**
 * The demo (mock) billing API behaves like the live one for the internal note and the payment note: same inputs, same
 * results. (The live side is tested in live-api.test.ts.)
 */

let allowed = true;
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/viewer")>()),
  getViewer: () => ({ can: () => allowed, employee: { empId: "ACV-0010" } }),
}));

// The demo API waits a moment to look like a server; the tests do not need to wait.
vi.mock("@/lib/api/mock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/mock")>()),
  mock: async <T>(fn: () => T) => {
    const result = fn();
    return result === undefined ? result : structuredClone(result);
  },
}));

const input = (extra: Partial<NewInvoiceInput> = {}): NewInvoiceInput => ({
  customerId: "cus-brightpath",
  type: "one_time",
  issueDate: new Date().toISOString(),
  termsDays: 14,
  currency: "PKR",
  lines: [{ description: "Website work", qty: 1, rate: "1500.00" }],
  reminders: [{ offsetDays: 0 }],
  notes: "Thank you for your business.",
  ...extra,
});

beforeEach(() => {
  allowed = true;
});

describe("demo billing: the internal note on an invoice", () => {
  it("is saved with a new invoice, trimmed, and kept apart from the customer note", async () => {
    const inv = await billingApi.create(input({ internalNotes: "  Private  " }), false);
    expect(inv.internalNotes).toBe("Private");
    expect(inv.notes).toBe("Thank you for your business.");
  });

  it("is left out when blank", async () => {
    for (const internalNotes of [undefined, "", "   "]) {
      const inv = await billingApi.create(input({ internalNotes }), false);
      expect(inv.internalNotes, JSON.stringify(internalNotes)).toBeUndefined();
    }
  });

  it("can be saved on its own in any status, and a blank note clears it", async () => {
    const statuses: InvoiceStatus[] = ["draft", "sent", "part_paid", "paid", "overdue", "cancelled"];
    for (const status of statuses) {
      const inv = await billingApi.create(input(), false);
      invoicesTable().find((i) => i.id === inv.id)!.status = status;
      const saved = await billingApi.saveInvoiceInternalNotes(inv.id, "  Agreed 5%  ");
      expect(saved.internalNotes, status).toBe("Agreed 5%");
      expect((await billingApi.invoice(inv.id)).invoice.internalNotes, status).toBe("Agreed 5%");
      const cleared = await billingApi.saveInvoiceInternalNotes(inv.id, "   ");
      expect(cleared.internalNotes, status).toBeUndefined();
    }
  });

  it("is refused for people who may not change invoices, and for an invoice that does not exist", async () => {
    const inv = await billingApi.create(input(), false);
    allowed = false;
    await expect(billingApi.saveInvoiceInternalNotes(inv.id, "Nope")).rejects.toMatchObject({ status: 403 });
    allowed = true;
    await expect(billingApi.saveInvoiceInternalNotes("missing", "Nope")).rejects.toMatchObject({ status: 404 });
  });
});

describe("demo billing: the note on a payment", () => {
  it("is saved with the payment, trimmed, and shown with the invoice's payments", async () => {
    const inv = await billingApi.create(input(), true);
    const payment = await billingApi.recordPayment(inv.id, { date: new Date().toISOString(), amount: "500", method: "bank_transfer", reference: "Transfer 48213", notes: "  Paid in two parts  " });
    expect(payment.notes).toBe("Paid in two parts");
    expect(payment.reference).toBe("Transfer 48213");
    expect((await billingApi.invoice(inv.id)).payments.find((p) => p.id === payment.id)?.notes).toBe("Paid in two parts");
  });

  it("is left out when blank", async () => {
    const inv = await billingApi.create(input(), true);
    const payment = await billingApi.recordPayment(inv.id, { date: new Date().toISOString(), amount: "100", method: "cash", notes: "   " });
    expect(payment.notes).toBeUndefined();
  });
});
