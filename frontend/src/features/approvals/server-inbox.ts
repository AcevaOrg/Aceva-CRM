/**
 * The rules about the server's approvals inbox (GET /approvals, POST /approvals/:id/{approve|reject}) that api.ts
 * applies: which item types it owns, and what it can decide.
 */
import { isLive } from "@/lib/api/http";
import type { Permission } from "@/lib/auth/permissions";
import type { ApprovalItem, ApprovalType, DecideOptions } from "./types";

/**
 * Items the server's inbox owns: the task reviews and extension requests when Module 5 is live, scorecards and rating
 * disputes when Module 6 is live, Won requests and commission lines when Module 15 is live. Everything else is decided
 * by its own provider.
 */
export function serverTypes(): ApprovalType[] {
  return [
    ...(isLive("m5") ? (["task_review", "extension"] as const) : []),
    ...(isLive("m6") ? (["scorecard", "dispute"] as const) : []),
    ...(isLive("m15") ? (["won_deal", "commission"] as const) : []),
  ];
}

/**
 * The Owner's commission decisions (the Director's own lines, and lines held because the earner left) need a fresh
 * password confirmation, and often a reason on approval, which only the commission screen asks for: the inbox endpoint
 * refuses them ("decide_on_commission_page"). Those rows open the commission screen instead of offering buttons. The
 * Director's own list holds normal lines only, which the inbox decides.
 */
export function forInbox(item: ApprovalItem, can: (p: Permission) => boolean): ApprovalItem {
  return item.type === "commission" && can("sales.commission_approve_director") ? { ...item, decideOnPage: true } : item;
}

/** What stops a decision from being sent to the server (it checks again), or null. */
export function decisionProblem(item: ApprovalItem, decision: "approve" | "reject", opts: DecideOptions): string | null {
  if (item.decideOnPage) return "Open it on the commission screen to decide it.";
  if ((item.type === "task_review" || item.type === "dispute") && decision === "approve" && !opts.rating) return "A rating from 1 to 5 is required.";
  if (decision !== "reject") return null;
  const reason = opts.reason?.trim() ?? "";
  if (!reason) return "A reason is required.";
  // Module 15 asks for a little more than the other modules.
  if ((item.type === "won_deal" || item.type === "commission") && reason.length < 5) return "Please give a reason of at least 5 characters.";
  return null;
}
