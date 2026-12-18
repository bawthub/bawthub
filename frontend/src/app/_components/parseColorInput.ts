/**
 * Parse a typed color into #rrggbb (lowercase), or null when it isn't one.
 * Accepts "#rrggbb", "rrggbb", "#rgb", "r, g, b", "r g b" and "rgb(r, g, b)"
 * with channels 0-255.
 */
export function parseColorInput(input: string): string | null {
  const text = input.trim().toLowerCase();
  const hex = text.match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return `#${digits}`;
  }
  const rgb = text.match(/^(?:rgb\s*\(\s*)?(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*\)?$/);
  if (!rgb) return null;
  if (text.startsWith("rgb") !== text.endsWith(")")) return null;
  const channels = rgb.slice(1, 4).map(Number);
  if (channels.some((n) => n > 255)) return null;
  return `#${channels.map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}
