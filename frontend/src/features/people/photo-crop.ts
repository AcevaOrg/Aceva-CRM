/**
 * The square a person chooses from a picture for their profile photo. The sums are kept apart from the screen so they can
 * be tested; `cropPhoto` draws the chosen square. A crop is a zoom and the centre of the square, in the picture's own
 * pixels, so it does not depend on how large the crop window is on screen.
 */

/** The longer side of the saved photo, in pixels. Avatars are small, so this is plenty and keeps the file light. */
export const PHOTO_OUTPUT_PX = 512;
export const MAX_ZOOM = 4;
/** The picture that is chosen may be large: only the small cropped square is uploaded. */
export const MAX_ORIGINAL_BYTES = 20 * 1024 * 1024;

export interface Size {
  width: number;
  height: number;
}

export interface Crop {
  /** 1 takes the whole shorter side of the picture; 4 takes a quarter of it. */
  zoom: number;
  /** Centre of the square, in the picture's pixels. */
  cx: number;
  cy: number;
}

export function photoFileProblem(file: { type: string; size: number }): string | null {
  if (file.type && file.type !== "image/png" && file.type !== "image/jpeg") return "Choose a JPEG or PNG picture.";
  if (file.size > MAX_ORIGINAL_BYTES) return `Choose a picture of ${MAX_ORIGINAL_BYTES / 1024 / 1024} MB or smaller.`;
  return null;
}

/** The side of the square cut out of the picture, in the picture's pixels. */
export const cropSide = (size: Size, zoom: number) => Math.min(size.width, size.height) / zoom;

/** The zoom kept in range and the square kept inside the picture. */
export function clampCrop(size: Size, crop: Crop): Crop {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, crop.zoom));
  const half = cropSide(size, zoom) / 2;
  const inside = (centre: number, length: number) => Math.min(length - half, Math.max(half, centre));
  return { zoom, cx: inside(crop.cx, size.width), cy: inside(crop.cy, size.height) };
}

/** As large as possible, in the middle. */
export const startCrop = (size: Size): Crop => ({ zoom: 1, cx: size.width / 2, cy: size.height / 2 });

/** The picture dragged by (dx, dy) screen pixels in a crop window `view` pixels wide, so the square moves the other way. */
export function dragCrop(size: Size, crop: Crop, dx: number, dy: number, view: number): Crop {
  if (view <= 0) return crop;
  const perPixel = cropSide(size, crop.zoom) / view;
  return clampCrop(size, { ...crop, cx: crop.cx - dx * perPixel, cy: crop.cy - dy * perPixel });
}

export const zoomCrop = (size: Size, crop: Crop, zoom: number) => clampCrop(size, { ...crop, zoom });

/** The square to draw (top-left and side, in the picture's pixels) and the side of the saved photo. */
export function cropRect(size: Size, crop: Crop) {
  const c = clampCrop(size, crop);
  const side = cropSide(size, c.zoom);
  return { sx: c.cx - side / 2, sy: c.cy - side / 2, side, out: Math.max(1, Math.min(PHOTO_OUTPUT_PX, Math.round(side))) };
}

/** The chosen square of a loaded picture as a JPEG. White behind, for PNG pictures with see-through parts. */
export function cropPhoto(image: HTMLImageElement, crop: Crop): Promise<Blob> {
  const { sx, sy, side, out } = cropRect({ width: image.naturalWidth, height: image.naturalHeight }, crop);
  const canvas = document.createElement("canvas");
  canvas.width = out;
  canvas.height = out;
  const context = canvas.getContext("2d");
  if (!context) return Promise.reject(new Error("This browser cannot crop pictures."));
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, out, out);
  context.imageSmoothingQuality = "high";
  context.drawImage(image, sx, sy, side, side, 0, 0, out, out);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture could not be cropped."))), "image/jpeg", 0.9));
}
