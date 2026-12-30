/**
 * Whether shrinking this picture to a model's size would make its text
 * unreadable (TASK-4662). Such a picture is uploaded at its own size and the
 * server shows it to a bot in parts. Either far taller than any phone screen,
 * or a big page; a photo can have as many pixels as a page and lose nothing,
 * so a JPEG counts only by its shape. Same rule as llm-bawt's `is_tall`
 * (media/asset_kinds.py).
 */
export function isTallPicture(width: number, height: number, type: string): boolean {
  if (height > 1568 && height >= width * 2.7) return true;
  if (type === "image/jpeg" || height <= 2400 || height < width * 1.65) return false;
  const phoneScreen = height <= 3200 && height >= width * 2.1 && height <= width * 2.5;
  return !phoneScreen;
}

/** Longest side the server can store (WebP's limit), and the most bytes sent for one. */
export const TALL_MAX_EDGE = 16_383;
export const TALL_MAX_BYTES = 10 * 1024 * 1024;
