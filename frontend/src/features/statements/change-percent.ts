/**
 * The change percentage of the statements screen. This is a LOCAL COPY of `changePercent` in `packages/contracts/src/statements.ts`
 * (design 4.11, RECONCILIATION B18). It MUST give the same answer as that function: the screen, the CSV and the KPI cards may never
 * disagree. It is a copy and not an import because the frontend only imports TYPES from `@aceva/contracts` (the package has no
 * browser build: `main` is `dist/index.js`, and `next.config.ts` does not transpile it), so a runtime import is not safe here.
 *
 * No imports on purpose: this file can be loaded outside Next for a check.
 *
 * Shared test vectors (the contracts test `statements.test.ts`, `describe('changePercent')`, is the reference; there is no
 * frontend test runner, so they are kept here as a table; `minBase` is '0' unless stated):
 *
 *   now                 before              minBase   result
 *   '2468500.00'        '1400000.00'        '0'       '+76.3'     total assets 31 Aug against 30 Jun
 *   '-4500.00'          '413000.00'         '0'       '-101.1'    net profit August against July
 *   '100.00'            '-50.00'            '0'       '+300.0'    a negative base divides by its absolute value
 *   '500000.00'         '0.00'              '0'       null        an amount against zero has no percentage (the screen shows a dash)
 *   '5'                 '-0.00'             '0'       null        negative zero is zero
 *   '-50.00'            '100.00'            '0'       '-150.0'
 *   '-100.00'           '-50.00'            '0'       '-100.0'
 *   '-50.00'            '-100.00'           '0'       '+50.0'
 *   '0.00'              '413000.00'         '0'       '-100.0'
 *   '17'                '16'                '0'       '+6.3'      6.25 exactly: halves round away from zero
 *   '15'                '16'                '0'       '-6.3'      -6.25 exactly
 *   '17'                '-16'               '0'       '+206.3'
 *   '2'                 '3'                 '0'       '-33.3'
 *   '1'                 '3'                 '0'       '-66.7'
 *   '1.0004'            '1'                 '0'       '+0.0'      never '-0.0'
 *   '0.9996'            '1'                 '0'       '+0.0'
 *   '100.00'            '100.00'            '0'       '+0.0'
 *   '1250'              '1000'              '0'       '+25.0'     the number of decimals does not matter
 *   '+1250.00'          '+1000.00'          '0'       '+25.0'
 *   '8784.70'           '4982.21'           '0'       '+76.3'     the same change in USD (one rate for both columns)
 *   '5'                 '0.20'              '0.50'    null        below the KPI base
 *   '5'                 '0.50'              '0.50'    '+900.0'    a base equal to minBase counts
 *   '5'                 '0.20'              '0'       '+2400.0'
 */

const DECIMAL = /^([+-]?)(\d+)(?:\.(\d+))?$/;

function toScaled(value: string, name: string): { units: bigint; scale: number } {
  const m = typeof value === "string" ? DECIMAL.exec(value) : null;
  if (!m) throw new RangeError(`${name} must be a decimal string such as 1250.00, not ${JSON.stringify(value)}`);
  const fraction = m[3] ?? "";
  const units = BigInt(m[2] + fraction);
  return { units: m[1] === "-" ? -units : units, scale: fraction.length };
}

/**
 * The change from `before` to `now` as a percentage with one decimal and a sign, as text: "+76.3", "-101.1", "+0.0" (the caller adds the
 * percent sign). `null` when `before` is zero or smaller than `minBase` (statements use '0'). Exact (BigInt), never floats.
 * Throws a RangeError for text that is not a decimal number.
 */
export function changePercent(now: string, before: string, minBase = "0"): string | null {
  const current = toScaled(now, "now");
  const base = toScaled(before, "before");
  const floor = toScaled(minBase, "minBase");
  if (floor.units < BigInt(0)) throw new RangeError("minBase must not be negative");

  const scale = Math.max(current.scale, base.scale, floor.scale);
  const atScale = (x: { units: bigint; scale: number }) => x.units * BigInt(10) ** BigInt(scale - x.scale);
  const baseUnits = atScale(base);
  const absBase = baseUnits < BigInt(0) ? -baseUnits : baseUnits;
  if (absBase === BigInt(0) || absBase < atScale(floor)) return null;

  const diff = atScale(current) - baseUnits;
  const absDiff = diff < BigInt(0) ? -diff : diff;
  // tenths of a percent = |diff| * 100 * 10 / |base|, rounded half up on the absolute value (= half away from zero)
  const scaled = absDiff * BigInt(1000);
  let tenths = scaled / absBase;
  if ((scaled % absBase) * BigInt(2) >= absBase) tenths += BigInt(1);
  const sign = diff < BigInt(0) && tenths !== BigInt(0) ? "-" : "+";
  return `${sign}${tenths / BigInt(10)}.${tenths % BigInt(10)}`;
}

/**
 * The change column of the screen: "+76.3%", "−101.1%" (a real minus sign, as the rest of the money display), or an em dash when there is
 * nothing to compare against (no previous amount, an amount against zero, or text that is not a number).
 */
export function changeLabel(now: string, before: string | undefined): string {
  if (before === undefined || before === "") return "—";
  try {
    const p = changePercent(now, before);
    return p === null ? "—" : `${p.replace("-", "−")}%`;
  } catch {
    return "—";
  }
}
