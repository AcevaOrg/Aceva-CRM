import { createHash } from 'node:crypto';

/**
 * A short tag for the current profile photo, taken from its storage key (every upload gets a new key). Screens add it to
 * the photo's address, so a new photo gets a new address: nobody keeps seeing an old cached copy, and the same photo can
 * be cached for a day. It says nothing about where the file is kept. Null when there is no photo.
 */
export function photoVersionOf(photoKey: string | null | undefined): string | null {
  return photoKey ? createHash('sha256').update(photoKey).digest('hex').slice(0, 12) : null;
}
