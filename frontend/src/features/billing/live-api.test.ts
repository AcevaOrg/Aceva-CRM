import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BillingCustomerView, BillingInvoiceDetailView, BillingInvoiceView, BillingPaymentView } from "@aceva/contracts";
import { liveBillingApi, mapInvoice } from "./live-api";
import { previewInvoiceOf } from "./logic";
import type { NewInvoiceInput, RecordPaymentInput } from "./types";

/**
 * The private "Internal note" on an invoice and the note on a payment, as the website sends and shows them (live mode).
 * The internal note is for the team only: it must never reach the invoice the customer sees.
 */

const PARTY = "3f0f8e1c-5b7a-4c1e-9a52-0a1b2c3d4e5f";
const BANK = "7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

function invoiceView(internalNotes: string | null = null, status: BillingInvoiceView["status"] = "draft"): BillingInvoiceView {
  return {
    id: "inv1",
    number: "DRAFT-0001",
    partyId: PARTY,
    partyName: "Example Technologies",
    kind: "one_time",
    period: null,
    periodStart: null,
    periodEnd: null,
    recurringRuleId: null,
    issueDate: "2026-10-15",
    dueDate: "2026-10-29",
    termsDays: 14,
    currency: "PKR",
    exchangeRate: "1.000000",
    total: "1500.00",
    paid: "0.00",
    pendingPayments: "0.00",
    balance: "1500.00",
    status,
    reminderOffsets: [-3, 0],
    assignedToEmpId: null,
    createdByEmpId: "ACV-0010",
    createdAt: "2026-10-15T05:00:00.000Z",
    issuedAt: null,
    issuedByEmpId: null,
    emailedAt: null,
    cancelledAt: null,
    cancelReason: null,
    entryId: null,
    entryNumber: null,
    entryStatus: null,
    cancelEntryNumber: null,
    cancelEntryStatus: null,
    sourceDealNumber: null,
    sourceDealOwnerEmpId: null,
    projectId: null,
    notes: "Thank you for your business.",
    internalNotes,
    lines: [{ lineNo: 1, description: "Website work", quantity: "1", unitPrice: "1500.00", amount: "1500.00", accountId: BANK, accountCode: "4100" }],
  };
}

function paymentView(notes: string | null = null): BillingPaymentView {
  return {
    id: "pay1",
    invoiceId: "inv1",
    invoiceNumber: "INV-2026-0001",
    partyId: PARTY,
    date: "2026-10-20",
    currency: "PKR",
    amount: "500.00",
    method: "bank_transfer",
    reference: "Transfer 48213",
    notes,
    bankAccountName: "Main account",
    entryNumber: null,
    entryStatus: null,
    recordedByEmpId: "ACV-0010",
    recordedAt: "2026-10-20T05:00:00.000Z",
  };
}

function customerView(): BillingCustomerView {
  return {
    id: PARTY,
    name: "Example Technologies",
    contactName: null,
    email: null,
    phone: null,
    country: null,
    address: null,
    currency: "PKR",
    termsDays: 14,
    taxId: null,
    notes: null,
    totalBilled: "0.00",
    outstanding: "0.00",
    invoiceCount: 0,
    lastPaymentAt: null,
    needsReview: false,
    createdFromDeal: null,
  };
}

function detailView(invoice: BillingInvoiceView, payments: BillingPaymentView[] = []): BillingInvoiceDetailView {
  return { invoice, customer: customerView(), payments, reminders: [], emails: [], recurringRule: null };
}

/** A fetch that answers with the given body and keeps the requests it was given. */
function serverThatAnswers(answer: unknown) {
  const sent: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ method: init?.method ?? "GET", url: String(url), body: init?.body ? JSON.parse(String(init.body)) : {} });
      return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
  return sent;
}

const invoiceInput = (extra: Partial<NewInvoiceInput> = {}): NewInvoiceInput => ({
  customerId: PARTY,
  type: "one_time",
  issueDate: "2026-10-15T06:00:00.000Z",
  termsDays: 14,
  currency: "PKR",
  lines: [{ description: "Website work", qty: 1, rate: "1500.00" }],
  reminders: [{ offsetDays: -3 }, { offsetDays: 0 }],
  notes: "Thank you for your business.",
  ...extra,
});

const paymentInput = (extra: Partial<RecordPaymentInput> = {}): RecordPaymentInput => ({
  date: "2026-10-20T07:00:00.000Z",
  amount: "500",
  method: "bank_transfer",
  reference: "Transfer 48213",
  bankAccountId: BANK,
  ...extra,
});

afterEach(() => vi.unstubAllGlobals());

describe("the internal note on an invoice the server sends", () => {
  it("shows the note", () => {
    expect(mapInvoice(invoiceView("We agreed a 5% discount by phone.")).internalNotes).toBe("We agreed a 5% discount by phone.");
  });

  it("shows no note (not an empty one) when there is none", () => {
    expect(mapInvoice(invoiceView(null)).internalNotes).toBeUndefined();
  });

  it("keeps the customer note and the internal note apart", () => {
    const inv = mapInvoice(invoiceView("Private"));
    expect(inv.notes).toBe("Thank you for your business.");
    expect(inv.internalNotes).toBe("Private");
  });

  it("comes with the invoice on its own page, and the payments carry their notes", async () => {
    serverThatAnswers(detailView(invoiceView("Private"), [paymentView("Paid in two parts"), paymentView(null)]));
    const detail = await liveBillingApi.invoice("inv1");
    expect(detail.invoice.internalNotes).toBe("Private");
    expect(detail.payments[0].notes).toBe("Paid in two parts");
    expect(detail.payments[1].notes).toBeUndefined();
  });
});

describe("the internal note the website sends when an invoice is created", () => {
  it("sends the note, trimmed", async () => {
    const sent = serverThatAnswers(detailView(invoiceView("Private")));
    const saved = await liveBillingApi.create(invoiceInput({ internalNotes: "  Private  " }), false);
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].url).toContain("/billing/invoices");
    expect(sent[0].body.internalNotes).toBe("Private");
    expect(saved.internalNotes).toBe("Private");
  });

  it("leaves the note out when it is blank, spaces, or missing", async () => {
    for (const internalNotes of [undefined, "", "   ", "\t "]) {
      const sent = serverThatAnswers(detailView(invoiceView(null)));
      await liveBillingApi.create(invoiceInput({ internalNotes }), false);
      expect("internalNotes" in sent[0].body, JSON.stringify(internalNotes)).toBe(false);
    }
  });

  it("sends the customer note as before, separately from the internal note", async () => {
    const sent = serverThatAnswers(detailView(invoiceView("Private")));
    await liveBillingApi.create(invoiceInput({ notes: "Pay by the 10th.", internalNotes: "Private" }), false);
    expect(sent[0].body).toMatchObject({ notes: "Pay by the 10th.", internalNotes: "Private" });
  });
});

describe("saving the internal note on its own", () => {
  it("sends PUT /billing/invoices/:id/internal-notes with the note, trimmed", async () => {
    const sent = serverThatAnswers(invoiceView("Agreed 5%"));
    const saved = await liveBillingApi.saveInvoiceInternalNotes("inv1", "  Agreed 5%  ");
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("PUT");
    expect(new URL(sent[0].url).pathname.endsWith("/billing/invoices/inv1/internal-notes")).toBe(true);
    expect(sent[0].body).toEqual({ notes: "Agreed 5%" });
    expect(saved.internalNotes).toBe("Agreed 5%");
  });

  it("sends a blank note to clear it, and shows none afterwards", async () => {
    const sent = serverThatAnswers(invoiceView(null));
    const saved = await liveBillingApi.saveInvoiceInternalNotes("inv1", "   ");
    expect(sent[0].body).toEqual({ notes: "" });
    expect(saved.internalNotes).toBeUndefined();
  });

  it("is sent for an invoice in any status (the website does not hold it back)", async () => {
    for (const status of ["draft", "issued", "part_paid", "paid", "overdue", "cancelled"] as const) {
      const sent = serverThatAnswers(invoiceView("Still private", status));
      const saved = await liveBillingApi.saveInvoiceInternalNotes("inv1", "Still private");
      expect(sent, status).toHaveLength(1);
      expect(sent[0].method, status).toBe("PUT");
      expect(saved.internalNotes, status).toBe("Still private");
    }
  });
});

describe("the note on a payment", () => {
  it("is sent, trimmed, and shown on the payment that comes back", async () => {
    const sent = serverThatAnswers(detailView(invoiceView(null, "issued"), [paymentView("Paid in two parts")]));
    const payment = await liveBillingApi.recordPayment("inv1", paymentInput({ notes: "  Paid in two parts  " }));
    expect(sent[0].method).toBe("POST");
    expect(new URL(sent[0].url).pathname.endsWith("/billing/invoices/inv1/payments")).toBe(true);
    expect(sent[0].body.notes).toBe("Paid in two parts");
    expect(payment.notes).toBe("Paid in two parts");
  });

  it("is left out when it is blank, spaces, or missing, and a payment without one shows none", async () => {
    for (const notes of [undefined, "", "   "]) {
      const sent = serverThatAnswers(detailView(invoiceView(null, "issued"), [paymentView(null)]));
      const payment = await liveBillingApi.recordPayment("inv1", paymentInput({ notes }));
      expect("notes" in sent[0].body, JSON.stringify(notes)).toBe(false);
      expect(payment.notes).toBeUndefined();
    }
  });

  it("keeps the reference apart from the note", async () => {
    const sent = serverThatAnswers(detailView(invoiceView(null, "issued"), [paymentView("A note")]));
    await liveBillingApi.recordPayment("inv1", paymentInput({ reference: "Transfer 48213", notes: "A note" }));
    expect(sent[0].body).toMatchObject({ reference: "Transfer 48213", notes: "A note" });
  });
});

describe("the invoice the customer sees never shows the internal note", () => {
  const SECRET = "SECRET: we may give a discount";

  it("is not in the data the invoice preview is given", () => {
    const preview = previewInvoiceOf(mapInvoice(invoiceView(SECRET)));
    expect("internalNotes" in preview).toBe(false);
    expect(JSON.stringify(preview)).not.toContain(SECRET);
  });

  it("keeps the customer note and the amounts the preview needs", () => {
    const preview = previewInvoiceOf(mapInvoice(invoiceView(SECRET)));
    expect(preview.notes).toBe("Thank you for your business.");
    expect(preview.total).toBe(1500);
    expect(preview.lines).toEqual([{ description: "Website work", qty: 1, rate: "1500.00", taxRate: undefined }]);
  });

  it("is not in the preview or print component, and the detail screen does not hand the whole invoice to it", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const preview = fs.readFileSync(path.join(here, "components", "invoice-preview.tsx"), "utf8");
    const detail = fs.readFileSync(path.join(here, "components", "invoice-detail.tsx"), "utf8");
    expect(preview).not.toMatch(/internalNotes/i);
    expect(detail).not.toMatch(/invoice=\{\{\s*\.\.\.inv/);
    expect(detail).toContain("invoice={previewInvoiceOf(inv)}");
  });
});
