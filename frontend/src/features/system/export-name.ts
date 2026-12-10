/**
 * The name of the downloaded audit log file (Module 12). The browser cannot read `Content-Disposition` from the API (a cross-origin
 * answer hides every header the server does not list in `exposedHeaders`, and the API lists none), so the name is computed here.
 * THE RULE MUST MATCH THE SERVER:
 *   - `backend/src/audit/rules/audit-export-format.ts`   `auditExportFileName` (the two days of the request, "all" for an open end)
 *   - `backend/src/common/export/watermark.ts`           `exportFileName` (the slug and the class word, here through the statements copy)
 * The audit log is HIGHLY CONFIDENTIAL and the server writes CSV only.
 *
 * Comparison table (rows of the backend test `audit-export-format.test.ts` and its rule):
 *
 *   from        to          server name
 *   2026-10-01  2026-10-31  audit-2026-10-01-2026-10-31-HIGHLY-CONFIDENTIAL.csv
 *   null        null        audit-all-all-HIGHLY-CONFIDENTIAL.csv
 *   2026-10-01  null        audit-2026-10-01-all-HIGHLY-CONFIDENTIAL.csv
 *   null        2026-10-31  audit-all-2026-10-31-HIGHLY-CONFIDENTIAL.csv
 */
import { exportFileName } from "@/features/statements/export-name";

/** The server's `auditExportFileName(from, to)`. An empty filter counts as no filter, as it does on the server. */
export function auditFileName(from: string | null | undefined, to: string | null | undefined): string {
  return exportFileName("audit", [from || "all", to || "all"], "csv");
}
