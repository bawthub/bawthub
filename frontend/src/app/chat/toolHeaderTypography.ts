import type { MinimumTextSize } from "@/lib/minimumTextSize";

// Use the next existing role, not a second arbitrary pixel scale. The selected
// floor participates BEFORE choosing the step: floor16 needs title18, not a
// label13 that silently clamps to the same16 as the body. These roles retain
// their px/rem browser-scaling safeguards in typography.css.
const HEADER_STEPS = [
  [13, "label"],
  [14, "body"],
  [16, "reading"],
  [18, "title"],
] as const;

export function toolHeaderFontSize(toolText: string, minimum: MinimumTextSize): string {
  const effectiveBody = Math.max(minimum, Number.parseFloat(toolText));
  const [, role] = HEADER_STEPS.find(([size]) => size > effectiveBody) ?? HEADER_STEPS[3];
  return `var(--text-${role})`;
}
