/**
 * The name of a downloaded spreadsheet file (Module 11). The browser cannot read `Content-Disposition` from the API (a cross-origin
 * answer hides every header the server does not list in `exposedHeaders`, and the API lists none), so the name is computed here.
 * THE RULE MUST MATCH THE SERVER:
 *   - `backend/src/common/export/watermark.ts`   `exportFileName` (the slug and the class word, here through the statements copy)
 *   - `backend/src/analysis/sheet-csv.ts`        `sheetCsvFileName` (the two days of the request, "start" and "end" when one is open)
 * The sheet is CONFIDENTIAL (statements are HIGHLY CONFIDENTIAL). The currency is never part of the name.
 *
 * Comparison table (every row is a vector of `sheet-csv.test.ts`):
 *
 *   from        to          server name
 *   2026-11-01  2026-11-30  ledger-sheet-2026-11-01-2026-11-30-CONFIDENTIAL.csv
 *   null        2026-11-30  ledger-sheet-start-2026-11-30-CONFIDENTIAL.csv
 *   2026-11-01  null        ledger-sheet-2026-11-01-end-CONFIDENTIAL.csv
 *   null        null        ledger-sheet-start-end-CONFIDENTIAL.csv
 */
import { exportFileName } from "@/features/statements/export-name";

/** The server's `sheetCsvFileName(from, to)`. */
export function sheetFileName(from: string | null, to: string | null): string {
  return exportFileName("ledger-sheet", [from ?? "start", to ?? "end"], "csv", "CONFIDENTIAL");
}
