/**
 * How far a figure that is shown on one line must shrink to fit the width it has: its share of the full size (never below `min`),
 * and whether it has to wrap at that smallest size because even that is too wide. Unknown widths (0 before layout) change nothing.
 */
export function fitScale(room: number, need: number, min = 0.5): { scale: number; wrap: boolean } {
  if (!(room > 0) || !(need > 0) || need <= room) return { scale: 1, wrap: false };
  const exact = room / need;
  // Rounded down, so the shrunk figure is never a hair too wide.
  if (exact >= min) return { scale: Math.floor(exact * 100) / 100, wrap: false };
  return { scale: min, wrap: true };
}
