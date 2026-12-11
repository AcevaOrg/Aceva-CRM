/**
 * Home dashboard, live only (the demo Home reads each module's own hooks).
 */
import type { HomeDashboardView } from "@aceva/contracts";
import { http } from "@/lib/api/http";

export const homeApi = {
  /**
   * GET /dashboard/home: the widgets of my role, in layout order. A widget I may not see is left out; one that failed is "error"; one
   * whose module is not built is "unavailable". It never carries a finance figure or a salary amount, and it never keeps a session alive.
   */
  dashboard: () => http.get<HomeDashboardView>("/dashboard/home"),
};
