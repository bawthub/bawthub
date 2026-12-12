/** Compact spacing at every width (TASK-2043); only the touch floors vary.
 *  TASK-2062: header and body inset is even on all four sides. */
export const TOOL_DISCLOSURE_TARGET = "min-h-6 max-sm:min-h-8 sm:[@media(pointer:coarse)]:min-h-8";
export const TOOL_HEADER_SPACING = `${TOOL_DISCLOSURE_TARGET} gap-1 p-1`;
/** TASK-3062: a header-only card drawn as a plain work-list row (22 px line). */
export const TOOL_ROW_SPACING = `${TOOL_DISCLOSURE_TARGET} gap-2 px-0.5 py-0`;
export const TOOL_BODY_PADDING = "p-1";
