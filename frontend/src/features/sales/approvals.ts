/**
 * Approvals provider for Module 15 (maker-checker, never the requester):
 *  - won deals marked by a salesperson wait for the Director (sales manager);
 *  - commission lines wait for the Director, then go to payroll (plan §20).
 * The CEO / Founder / Owner sees both lists on the sales screens but approves nothing here.
 * Mock mode only: with Module 15 live both kinds come from the server's approvals inbox, and this gives none.
 */
import type { ApprovalItem, ApprovalProvider } from "@/features/approvals/types";
import { isLive } from "@/lib/api/http";
import { employeeName } from "@/lib/directory";
import { canConfirmWon, canDecideCommission, commissionLines, companiesTable, dealsTable, handoverDeal } from "./api";
import { SERVICE_LABEL } from "./logic";

export const salesApprovals: ApprovalProvider = {
  key: "sales",
  list: (viewer) => {
    const items: ApprovalItem[] = [];
    // Live (m15): Won requests come from the server's approvals inbox, never from the demo data.
    if (viewer.can("sales.team") && !isLive("m15")) {
      dealsTable()
        .filter((d) => d.stage === "won" && d.wonStatus === "pending" && canConfirmWon(viewer, d))
        .forEach((d) => {
          const company = companiesTable().find((c) => c.id === d.companyId)?.name ?? "—";
          items.push({
            id: `won_deal:${d.id}`,
            type: "won_deal",
            refId: d.id,
            refNumber: d.number,
            title: `${company} marked as Won`,
            subtitle: `${SERVICE_LABEL[d.service]} · ${employeeName(d.ownerEmpId)} asks you to confirm. A draft invoice is created on confirmation.`,
            requester: d.ownerEmpId,
            amount: d.value,
            createdAt: d.wonRequestedAt ?? d.updatedAt,
            href: `/sales/deals/${d.id}`,
            approveLabel: "Confirm won",
            rejectLabel: "Not yet",
          });
        });
    }
    // Live (m15): commission lines also come from the server's inbox only; the demo lines are never shown.
    if (viewer.can("sales.commission_approve") && !isLive("m15")) {
      commissionLines()
        .filter((c) => canDecideCommission(viewer, c))
        .forEach((c) =>
          items.push({
            id: `commission:${c.id}`,
            type: "commission",
            refId: c.id,
            refNumber: c.dealNumber,
            title: `Commission for ${employeeName(c.empId)}`,
            subtitle: `${c.ratePercent}% of the first payment on ${c.invoiceNumber}. Goes to payroll as a bonus line.`,
            requester: c.empId,
            amount: c.amount,
            createdAt: c.invoicePaidAt,
            href: "/sales/targets?tab=commission",
            approveLabel: "Approve and send to payroll",
          }),
        );
    }
    return items;
  },
  decide: (item, decision, viewer, opts) => {
    if (isLive("m15")) return; // decided on the server (features/approvals/api.ts)
    const me = viewer.employee.empId;
    const now = new Date().toISOString();
    if (item.type === "won_deal") {
      const d = dealsTable().find((x) => x.id === item.refId);
      if (!d || d.wonStatus !== "pending" || !canConfirmWon(viewer, d)) return;
      if (decision === "approve") handoverDeal(d, me);
      else {
        d.stage = d.previousStage ?? "negotiation";
        d.wonStatus = undefined;
        d.history.push({ stage: d.stage, at: now, by: me, note: `Won not confirmed: ${opts.reason ?? ""}` });
      }
    }
    if (item.type === "commission") {
      const c = commissionLines().find((x) => x.id === item.refId);
      if (!c || !canDecideCommission(viewer, c)) return;
      c.status = decision === "approve" ? "sent_to_payroll" : "rejected";
      c.approvedBy = me;
      c.approvedAt = now;
      if (decision === "approve") c.payrollMonth = now.slice(0, 7);
      else c.rejectReason = opts.reason;
    }
  },
};
