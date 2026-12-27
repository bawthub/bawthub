"use client";

import { create } from "zustand";

export interface OpenApproval {
  requestId: string;
  botId: string;
  /** It popped up unasked, so it closes itself once decided. */
  closesWhenDecided?: boolean;
  /** A decision pressed in it is on its way, so it closes once decided. */
  deciding?: boolean;
}

interface ApprovalModalStore {
  /** The open approval's request id + bot, or null when closed. */
  open: OpenApproval | null;
  /**
   * Request ids the user explicitly closed. `autoOpenApproval` honours this so
   * a dismissed card never re-pops on a duplicate/replayed event. Manual
   * `openApproval` (bell click) ignores it.
   */
  dismissed: Set<string>;
  /** Open the shared approval card (manual — e.g. bell click). Always opens.
   *  `closesWhenDecided` is for bringing back one that had popped up by itself. */
  openApproval: (requestId: string, botId: string, closesWhenDecided?: boolean) => void;
  /**
   * Auto-open from a live `tool_approval_required` event. No-ops if a card is
   * already open (don't steal focus from a decision in progress) or this
   * request was already dismissed by the user.
   */
  autoOpenApproval: (requestId: string, botId: string) => void;
  /** Close the modal, remembering the dismissal so it won't auto-reopen. */
  closeApproval: () => void;
  /** A decision was pressed in this request's popup (true), or sending it failed (false). */
  decidingApproval: (requestId: string, deciding: boolean) => void;
  /**
   * Forget a resolved request. A popup showing it closes if it popped up by
   * itself or is being decided here; one the person opened stays, to show what
   * was decided.
   */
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
  openApproval: (requestId, botId, closesWhenDecided) => set({ open: { requestId, botId, closesWhenDecided } }),
  autoOpenApproval: (requestId, botId) => {
    if (!requestId || !botId) return;
    const { open, dismissed } = get();
    if (open) return; // a card is already up — don't yank it away
    if (dismissed.has(requestId)) return; // user already closed this one
    set({ open: { requestId, botId, closesWhenDecided: true } });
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
  decidingApproval: (requestId, deciding) => {
    const { open } = get();
    if (open?.requestId === requestId) set({ open: { ...open, deciding } });
  },
  resolveApproval: (requestId) => {
    const cur = get().open;
    const dismissed = new Set(get().dismissed);
    dismissed.delete(requestId);
    set({
      dismissed,
      open: cur?.requestId === requestId && (cur.closesWhenDecided || cur.deciding) ? null : cur,
    });
  },
}));
