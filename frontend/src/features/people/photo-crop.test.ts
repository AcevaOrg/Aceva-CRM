import { describe, expect, it } from 'vitest';
import { clampCrop, cropRect, dragCrop, MAX_ORIGINAL_BYTES, MAX_ZOOM, photoFileProblem, startCrop, zoomCrop } from './photo-crop';

const wide = { width: 1600, height: 900 };
const tall = { width: 900, height: 1600 };

describe('choosing the square for a profile photo', () => {
  it('starts with the whole shorter side, in the middle', () => {
    expect(cropRect(wide, startCrop(wide))).toEqual({ sx: 350, sy: 0, side: 900, out: 512 });
    expect(cropRect(tall, startCrop(tall))).toEqual({ sx: 0, sy: 350, side: 900, out: 512 });
  });

  it('dragging the picture moves the square the other way, and never past an edge', () => {
    // In a 300 px window one screen pixel is 3 picture pixels.
    const right = dragCrop(wide, startCrop(wide), 50, 0, 300);
    expect(cropRect(wide, right).sx).toBe(200);
    expect(cropRect(wide, dragCrop(wide, startCrop(wide), 10_000, 10_000, 300))).toMatchObject({ sx: 0, sy: 0 });
    expect(cropRect(wide, dragCrop(wide, startCrop(wide), -10_000, -10_000, 300))).toMatchObject({ sx: 700, sy: 0 });
  });

  it('a window with no size yet changes nothing', () => {
    expect(dragCrop(wide, startCrop(wide), 50, 50, 0)).toEqual(startCrop(wide));
  });

  it('zooming keeps the middle of the square where it was, between 1 and the most allowed', () => {
    const closer = zoomCrop(wide, startCrop(wide), 2);
    expect(cropRect(wide, closer)).toEqual({ sx: 575, sy: 225, side: 450, out: 450 }); // never blown up past what is there
    expect(zoomCrop(wide, startCrop(wide), 100).zoom).toBe(MAX_ZOOM);
    expect(zoomCrop(wide, startCrop(wide), 0.1).zoom).toBe(1);
  });

  it('zooming out near an edge brings the square back inside the picture', () => {
    const corner = dragCrop(wide, zoomCrop(wide, startCrop(wide), 3), 10_000, 10_000, 300);
    expect(cropRect(wide, corner)).toMatchObject({ sx: 0, sy: 0, side: 300 });
    expect(cropRect(wide, zoomCrop(wide, corner, 1))).toMatchObject({ sx: 0, sy: 0, side: 900 });
    expect(clampCrop(wide, { zoom: 1, cx: -50, cy: 5_000 })).toEqual({ zoom: 1, cx: 450, cy: 450 });
  });

  it('refuses other kinds of file and very large ones, and lets the browser judge a file with no kind', () => {
    expect(photoFileProblem({ type: 'image/jpeg', size: 1000 })).toBeNull();
    expect(photoFileProblem({ type: 'image/png', size: MAX_ORIGINAL_BYTES })).toBeNull();
    expect(photoFileProblem({ type: '', size: 10 })).toBeNull();
    expect(photoFileProblem({ type: 'image/gif', size: 10 })).toBe('Choose a JPEG or PNG picture.');
    expect(photoFileProblem({ type: 'image/jpeg', size: MAX_ORIGINAL_BYTES + 1 })).toBe('Choose a picture of 20 MB or smaller.');
  });
});
