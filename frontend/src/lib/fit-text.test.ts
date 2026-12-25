import { describe, expect, it } from 'vitest';
import { fitScale } from './fit-text';

describe('fitScale (a figure shrinks only as far as it must)', () => {
  it('keeps the full size when the figure fits, exactly or with room to spare', () => {
    expect(fitScale(300, 120)).toEqual({ scale: 1, wrap: false });
    expect(fitScale(250, 250)).toEqual({ scale: 1, wrap: false });
  });

  it('shrinks to the width there is, rounded down so it always fits', () => {
    expect(fitScale(200, 250)).toEqual({ scale: 0.8, wrap: false });
    const { scale } = fitScale(233, 301);
    expect(scale).toBe(0.77);
    expect(301 * scale).toBeLessThanOrEqual(233);
  });

  it('never goes below the smallest size: past it the figure wraps instead of being cut off', () => {
    expect(fitScale(100, 250)).toEqual({ scale: 0.5, wrap: true });
    expect(fitScale(100, 250, 0.6)).toEqual({ scale: 0.6, wrap: true });
    expect(fitScale(125, 250)).toEqual({ scale: 0.5, wrap: false }); // exactly half still fits on one line
  });

  it('changes nothing while the widths are not known (before layout, or no layout at all)', () => {
    for (const [room, need] of [[0, 250], [250, 0], [NaN, 250], [250, NaN], [-5, 10]]) {
      expect(fitScale(room, need)).toEqual({ scale: 1, wrap: false });
    }
  });
});
