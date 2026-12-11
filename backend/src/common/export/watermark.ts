/**
 * The watermark line and the file name of every exported file (shared design 4.2). Pure, no Nest and no database.
 *
 *   watermarkLine('ACV-0003', at)                      'Confidential, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)'
 *   watermarkLine('ACV-0003', at, 'highly_confidential')   'HIGHLY CONFIDENTIAL, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)'
 *
 * The time is shown in Pakistan time (UTC+5 all year, no daylight saving). The day has no leading zero ("5 Jan 2027"), the month
 * is a three-letter English name, the hour and minute are two digits.
 */
import { pkDate, pkMinuteOfDay } from '../pakistan-time';

export type ExportClass = 'confidential' | 'highly_confidential';

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const LINE_LABEL: Record<ExportClass, string> = { confidential: 'Confidential', highly_confidential: 'HIGHLY CONFIDENTIAL' };

/** The class word at the end of a file name, before the extension. */
const FILE_SUFFIX: Record<ExportClass, string> = { confidential: 'CONFIDENTIAL', highly_confidential: 'HIGHLY-CONFIDENTIAL' };

const two = (n: number) => String(n).padStart(2, '0');

/** The one line that is written first in every exported file and in the header of every printable page. */
export function watermarkLine(empId: string, at: Date, cls: ExportClass = 'confidential'): string {
  const [year, month, day] = pkDate(at).split('-').map(Number);
  const minuteOfDay = pkMinuteOfDay(at);
  const time = `${two(Math.floor(minuteOfDay / 60))}:${two(minuteOfDay % 60)}`;
  return `${LINE_LABEL[cls]}, exported by ${empId} on ${day} ${MONTH_NAMES[month - 1]} ${year} ${time} (Pakistan time)`;
}

/** Lower case, every run of characters outside a-z and 0-9 becomes one hyphen, no hyphen at either end. */
function slug(part: string): string {
  return part
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * A file name that can be used in a header and on any disk: only a-z, 0-9 and hyphens, then the class word in capitals, then the
 * extension. Example: exportFileName('statements', ['balance-sheet', '2026-07-01', '2026-11-30'], 'confidential', 'csv') gives
 * 'statements-balance-sheet-2026-07-01-2026-11-30-CONFIDENTIAL.csv'. Pass constants and dates only, never text a person typed
 * (anything unusual is turned into a hyphen anyway, so a space, a slash or a quote can never reach the name).
 */
export function exportFileName(kind: string, parts: readonly string[], cls: ExportClass, ext: 'csv' | 'html'): string {
  const stem = [kind, ...parts].map(slug).filter((s) => s.length > 0).join('-') || 'export';
  return `${stem}-${FILE_SUFFIX[cls]}.${ext}`;
}
