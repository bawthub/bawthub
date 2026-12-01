/** Preserve the most recent reasoning text in compact live surfaces. */
// The preview keeps at most 480 chars of the last 3 lines; scanning a bounded
// tail keeps this O(1) per render instead of splitting 50k+ of reasoning.
const PREVIEW_SCAN_CHARS = 4_000;

export function compactReasoningPreview(reasoning: string): string {
  const latestLines = reasoning
    .slice(-PREVIEW_SCAN_CHARS)
    .trim()
    .split(/\n+/)
    .map((line) => line
      .trim()
      .replace(/^\s*(?:[-+>]\s+|#{1,6}\s*)/, "")
      .replace(/[*_`~]/g, "")
      .replace(/\s+/g, " ")
      .trim())
    .filter(Boolean)
    .slice(-3);
  const preview = latestLines.join("\n");
  return preview.length > 480 ? `…${preview.slice(-479)}` : preview;
}
