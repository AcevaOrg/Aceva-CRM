/**
 * Navigation: the single source of truth (spec §4.2).
 * Items without the required permission are not rendered.
 */
import type { LucideIcon } from "lucide-react";
import {
  Activity, Bell, BookOpen, CalendarCheck, CalendarClock, CalendarDays, ChartColumn, CreditCard, Gauge, KeyRound,
  House, Inbox, ListTodo, Lock, Megaphone, MessagesSquare, Network, Plug, Receipt, Repeat,
  ScrollText, Settings, Sheet, SquareKanban, Sunrise, Target, UserRound, Users, Wallet, Contact, FileText, ChartLine,
} from "lucide-react";
import type { Zone } from "@/types";
import type { Permission } from "@/lib/auth/permissions";
import { serverPartOn } from "@/lib/api/http";

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  zone: Zone;
  /** Visible if the viewer has ANY of these. */
  permission?: Permission | Permission[];
  /** Plan module number, for developers (not shown in the UI). */
  module: string;
  phase2?: boolean;
  /** The switches of the server part behind this page: with the real sign-in and none of them on, it is hidden. */
  needs?: string[];
  /** Extra words for the command palette. */
  keywords?: string[];
  /** Match only this exact path (for section roots like /sales). */
  exact?: boolean;
  /** Other path prefixes that belong to this item (e.g. /sales/deals → Pipeline). */
  aliases?: string[];
}

export interface NavSection {
  zone: Zone;
  label: string | null;
  items: NavItem[];
}

export const ZONE_LABEL: Record<Zone, string> = {
  home: "Home",
  work: "People and work",
  finance: "Finance",
  sales: "Sales",
  control: "Control",
};

/** Anyone holding one of these can have items in the Approvals inbox. (finance.close is not here: Finance runs the close, the Director approves it.) */
export const APPROVER_PERMISSIONS: Permission[] = [
  "leave.approve", "task.review", "finance.entry_approve", "payroll.review", "payroll.approve",
  "sales.team", "sales.commission_approve", "attendance.approve_correction",
];

export const NAV: NavSection[] = [
  {
    zone: "home",
    label: null,
    items: [
      { label: "Home", href: "/", icon: House, zone: "home", module: "M12", keywords: ["dashboard", "my day"] },
      { label: "Approvals", href: "/approvals", icon: Inbox, zone: "home", module: "cross", permission: APPROVER_PERMISSIONS, keywords: ["inbox", "approve", "review"] },
    ],
  },
  {
    zone: "work",
    label: "People and work",
    items: [
      { label: "Tasks", href: "/tasks", icon: ListTodo, zone: "work", module: "M5", permission: "task.view_own", keywords: ["todo", "assign", "board", "workload"] },
      { label: "Attendance", href: "/attendance", icon: CalendarCheck, zone: "work", module: "M7", permission: "attendance.self", keywords: ["check in", "check out", "late"] },
      { label: "Leave", href: "/leave", icon: CalendarDays, zone: "work", module: "M7", permission: "leave.request", keywords: ["holiday", "vacation", "time off"] },
      { label: "Performance", href: "/performance", icon: Gauge, zone: "work", module: "M6", permission: "performance.view_own", keywords: ["scorecard", "score", "review"] },
      { label: "People", href: "/people", icon: Users, zone: "work", module: "M3", permission: "people.view_directory", keywords: ["directory", "employee", "profile"] },
      { label: "Employee accounts", href: "/people/accounts", icon: KeyRound, zone: "work", module: "M3", permission: "people.view_personal", keywords: ["login", "credentials", "create account", "locked", "password", "first sign-in"] },
      { label: "Payroll", href: "/payroll", icon: Wallet, zone: "work", module: "M8", permission: ["payroll.view_own", "payroll.view"], keywords: ["salary", "payslip"] },
      { label: "Messages", href: "/messages", icon: MessagesSquare, zone: "work", module: "M14", permission: "comms.use", keywords: ["chat", "channel", "dm"] },
      { label: "Announcements", href: "/announcements", icon: Megaphone, zone: "work", module: "M14", permission: "comms.use" },
      { label: "Meetings", href: "/meetings", icon: CalendarClock, zone: "work", module: "M14", permission: "comms.use", keywords: ["agenda", "calendar"] },
    ],
  },
  {
    zone: "finance",
    label: "Finance",
    items: [
      // The finance sections, in the order the company set them out (docs/FINANCE-MODULE.md); supporting screens follow.
      { label: "Daily records", href: "/finance/daily-records", icon: CalendarDays, zone: "finance", module: "M9", permission: "finance.view", keywords: ["expense", "income", "daily", "cash book"] },
      { label: "General ledger", href: "/finance/ledger", icon: BookOpen, zone: "finance", module: "M9", permission: "finance.view", keywords: ["journal", "entry", "double entry", "debit", "credit"] },
      { label: "Financial statements", href: "/finance/statements", icon: FileText, zone: "finance", module: "M10", permission: "statements.view", needs: ["m9", "m10"], keywords: ["balance sheet", "income", "cash flow", "equity"] },
      { label: "Invoices", href: "/billing", icon: CreditCard, zone: "finance", module: "M13", permission: "billing.view", keywords: ["billing", "receivable", "payment", "customer"] },
      { label: "Bills", href: "/finance/bills", icon: Receipt, zone: "finance", module: "M9", permission: "finance.view", keywords: ["payable", "vendor", "expense"] },
      { label: "Subscriptions", href: "/billing/subscriptions", icon: Repeat, zone: "finance", module: "M13", permission: "subscriptions.view", keywords: ["renewal", "apollo", "domain"] },
      { label: "Insights", href: "/finance/insights", icon: ChartColumn, zone: "finance", module: "M11", permission: "insights.view", needs: ["m9", "m11"], keywords: ["dashboard", "graphs", "charts"] },
      { label: "Month close", href: "/finance/close", icon: Lock, zone: "finance", module: "M9", permission: "finance.close" },
      { label: "Spreadsheet", href: "/finance/sheet", icon: Sheet, zone: "finance", module: "M11", permission: "sheet.view", needs: ["m11"], keywords: ["grid", "excel"] },
    ],
  },
  {
    zone: "sales",
    label: "Sales",
    items: [
      { label: "My sales day", href: "/sales", icon: Sunrise, zone: "sales", module: "M15", permission: "sales.own", phase2: true, exact: true, keywords: ["targets", "follow up"] },
      { label: "Leads", href: "/sales/leads", icon: Contact, zone: "sales", module: "M15", permission: "sales.own", phase2: true, keywords: ["prospect", "crm"] },
      { label: "Pipeline", href: "/sales/pipeline", icon: SquareKanban, zone: "sales", module: "M15", permission: "sales.own", phase2: true, aliases: ["/sales/deals"], keywords: ["deals", "kanban"] },
      { label: "Sales reports", href: "/sales/reports", icon: ChartLine, zone: "sales", module: "M15", permission: "sales.own", phase2: true, keywords: ["daily report", "scorecard"] },
      { label: "Targets and commission", href: "/sales/targets", icon: Target, zone: "sales", module: "M15", permission: ["sales.targets", "sales.commission_view"], phase2: true },
    ],
  },
  {
    zone: "control",
    label: "Control",
    items: [
      { label: "Org and access", href: "/org", icon: Network, zone: "control", module: "M1", permission: "org.view", keywords: ["org chart", "roles", "permissions", "hierarchy"] },
      { label: "Activity", href: "/activity", icon: Activity, zone: "control", module: "M4", permission: "activity.view_own", keywords: ["tracking", "online", "timeline", "alerts"] },
      { label: "Audit log", href: "/audit", icon: ScrollText, zone: "control", module: "M12", permission: "audit.view", needs: ["m12", "m12a"] },
      { label: "Integrations", href: "/integrations", icon: Plug, zone: "control", module: "M16", permission: "integrations.view", phase2: true, keywords: ["apollo", "millionverifier", "mailbox", "sync"] },
      { label: "Settings", href: "/settings", icon: Settings, zone: "control", module: "M12", permission: "settings.view" },
    ],
  },
];

export const FOOTER_NAV: NavItem[] = [
  { label: "My account", href: "/account", icon: UserRound, zone: "control", module: "M2", keywords: ["password", "2fa", "devices"] },
  { label: "Notifications", href: "/notifications", icon: Bell, zone: "control", module: "M12" },
];

export const PHASE2_ENABLED = process.env.NEXT_PUBLIC_ENABLE_PHASE2 !== "false";

/** Whether this build shows the item at all (phase 2 items, and pages whose server part is off). */
export function navItemOn(item: NavItem) {
  return (!item.phase2 || PHASE2_ENABLED) && (!item.needs || serverPartOn(item.needs));
}

export function allNavItems() {
  return [...NAV.flatMap((s) => s.items), ...FOOTER_NAV];
}

/** Length of the longest prefix of `pathname` this item owns (0 = no match). */
function matchScore(item: NavItem, pathname: string) {
  if (item.href === "/" || item.exact) return pathname === item.href ? item.href.length : 0;
  return Math.max(0, ...[item.href, ...(item.aliases ?? [])].filter((h) => pathname === h || pathname.startsWith(h + "/")).map((h) => h.length));
}

/** Find the nav item (and so the zone) for a pathname: longest matching prefix wins. Used by sidebar and breadcrumb. */
let myPayslips: NavItem | undefined;

/**
 * The menu entry as this person knows it. Without payroll access the Payroll page holds only their own payslips, so it is
 * called "My payslips": "Payroll" read as part of the finance section. The same object each time, so the menu is not redrawn.
 */
export function navForViewer<T extends NavItem | undefined>(item: T, can: (permission: Permission) => boolean): T {
  if (item?.href !== "/payroll" || can("payroll.view")) return item;
  myPayslips ??= { ...item, label: "My payslips" };
  return myPayslips as T;
}

export function matchNav(pathname: string): NavItem | undefined {
  let best: NavItem | undefined;
  let bestScore = 0;
  for (const item of allNavItems()) {
    const s = matchScore(item, pathname);
    if (s > bestScore) {
      best = item;
      bestScore = s;
    }
  }
  return best;
}
