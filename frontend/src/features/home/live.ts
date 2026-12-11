/**
 * Which parts of the Home dashboard talk to the real API. Both values are read once and never change while the app runs, so a widget
 * that picks its live or demo component from them always calls its hooks in the same order.
 */
import { live12 } from "@/features/system/live";
import { isLive } from "@/lib/api/http";

/**
 * Module 12 part D: the widgets come from ONE call, GET /dashboard/home (NEXT_PUBLIC_LIVE_MODULES contains m12 or m12d, together with
 * m1, m2 and m5 to m9, whose screens the widgets link to).
 */
export const HOME_LIVE = live12("d");

/** The two finance cards are never in that call: they come from Module 11's own finance endpoints. */
export const HOME_FINANCE_LIVE = isLive("m11");
