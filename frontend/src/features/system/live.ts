/**
 * Module 12's live switches (design 8.1; RECONCILIATION B21). `m12` in NEXT_PUBLIC_LIVE_MODULES switches the whole module; each part
 * also has its own flag, so the parts can be moved over one at a time:
 *
 *   m12a  the audit log screen (search, integrity status, export)
 *   m12b  backups (Settings -> Backups)
 *   m12c  notifications: the bell, the notifications page and the email preferences
 *   m12d  the home screens (`GET /dashboard/home`)
 *   m12e  settings (company, alert rules, retention, the linked panels, the read-only security rules and the change history)
 *
 * Every part needs the real login (m1 and m2 live). NEXT_PUBLIC_API_MODE=live switches everything. The flags never change while the app
 * runs, so a component may choose its hooks with them. Documented in frontend/.env.example.
 */
import { isLive } from "@/lib/api/http";

export type Live12Part = "a" | "b" | "c" | "d" | "e";

export const live12 = (part: Live12Part) => isLive("m12") || isLive(`m12${part}`);
