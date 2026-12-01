/**
 * TASK-705: tiny store owning LinkToTaskModal's open state.
 *
 * A message component can call `openLinkTurnModal({...})` without prop-
 * drilling a callback through MessageList → ChatUI. ChatUI (or any other
 * host) renders the modal once when `state !== null`.
 */
import { create } from "zustand";

export interface LinkTurnParams {
  sessionId: string;
  botId: string;
  triggerMessageId: string;
  turnId?: string | null;
  initialTaskRef?: string | null;
}

interface LinkTaskModalState {
  linkTurn: LinkTurnParams | null;
  openLinkTurn: (params: LinkTurnParams) => void;
  close: () => void;
}

export const useLinkTaskModalStore = create<LinkTaskModalState>((set) => ({
  linkTurn: null,
  openLinkTurn: (params) => set({ linkTurn: params }),
  close: () => set({ linkTurn: null }),
}));
