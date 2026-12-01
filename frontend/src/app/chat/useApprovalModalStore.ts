"use client";

import { create } from "zustand";

interface ApprovalModalStore {
  /** The open approval's request id + bot, or null when closed. */
  open: { requestId: string; botId: string } | null;
  /**
   * Request ids the user explicitly closed. `autoOpenApproval` honours this so
   * a dismissed card never re-pops on a duplicate/replayed event. Manual
   * `openApproval` (bell click) ignores it.
   */
  dismissed: Set<string>;
  /** Open the shared approval card (manual — e.g. bell click). Always opens. */
  openApproval: (requestId: string, botId: string) => void;
  /**
   * Auto-open from a live `tool_approval_required` event. No-ops if a card is
   * already open (don't steal focus from a decision in progress) or this
   * request was already dismissed by the user.
   */
  autoOpenApproval: (requestId: string, botId: string) => void;
  /** Close the modal, remembering the dismissal so it won't auto-reopen. */
  closeApproval: () => void;
  /** Forget a resolved request, and close the modal if it's the one showing. */
  resolveApproval: (requestId: string) => void;
}

/**
 * Single source of truth for "which approval is open in the bell modal".
 *
 * The shared <ApprovalCard> is mounted at the app root via <GlobalApprovalModal>
 * (TASK-305). Two entry points pop the same Approve/Cancel/Deny card in place —
 * no navigation to the chat:
 *   - the notification bell calls openApproval(requestId, botId) (manual)
 *   - a live `tool_approval_required` event calls autoOpenApproval(...) so a
 *     gated tool surfaces immediately regardless of which bot's chat is focused
 *     (the inline card only renders when that tool's activity card is in view —
 *     this is the app-wide fallback so an approval never sits unseen).
 * Mirrors useTaskModalStore / GlobalTaskModal.
 */
export const useApprovalModalStore = create<ApprovalModalStore>((set, get) => ({
  open: null,
  dismissed: new Set<string>(),
  openApproval: (requestId, botId) => set({ open: { requestId, botId } }),
  autoOpenApproval: (requestId, botId) => {
    if (!requestId || !botId) return;
    const { open, dismissed } = get();
    if (open) return; // a card is already up — don't yank it away
    if (dismissed.has(requestId)) return; // user already closed this one
    set({ open: { requestId, botId } });
  },
  closeApproval: () => {
    const cur = get().open;
    if (!cur) {
      set({ open: null });
      return;
    }
    const dismissed = new Set(get().dismissed);
    dismissed.add(cur.requestId);
    set({ open: null, dismissed });
  },
  resolveApproval: (requestId) => {
    const cur = get().open;
    const dismissed = new Set(get().dismissed);
    dismissed.delete(requestId);
    set({
      dismissed,
      open: cur && cur.requestId === requestId ? null : cur,
    });
  },
}));
