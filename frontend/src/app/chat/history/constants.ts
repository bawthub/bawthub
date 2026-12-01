/**
 * History page-size constants — shared by useChatHistory.ts (loaders) and
 * turnLogBackfill.ts (fallback window sizing).
 *
 * Moved from ChatUI.tsx (TASK-193 phase 5).
 */
export const HISTORY_PAGE_SIZE = 10;
export const HISTORY_MAX_INITIAL_PAGES = 1;
export const HISTORY_INITIAL_MAX_MESSAGES = HISTORY_PAGE_SIZE * HISTORY_MAX_INITIAL_PAGES;
// A history page can contain resets, interrupted prompts, or other rows that do
// not pair one-to-one with completed turns. Fetch one turn per visible message
// so every assistant row in the recent window has a chance to hydrate metadata.
export const TURN_LOG_FALLBACK_LIMIT = HISTORY_INITIAL_MAX_MESSAGES;
