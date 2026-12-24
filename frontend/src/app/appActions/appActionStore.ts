import { create } from "zustand";
import type { AppActionId } from "@/lib/appActions";
import { stopAllPlayback } from "../chat/voice/stopAllPlayback";
import { cycleActiveBot } from "./botCycle";

export interface AppActionContext {
  /** Free text to prefill, e.g. the words after a slash trigger. */
  text?: string;
}

/** An open action surface with its prefill. `openId` changes on every run so
 *  a second run reopens with its own prefill. */
export interface OpenSurface {
  prefill: string;
  openId: number;
}

interface AppActionState {
  /** Open Message bots dialog; null when closed. */
  messageBots: OpenSurface | null;
  closeMessageBots: () => void;
  /** Open Feedback dialog; null when closed. */
  feedback: OpenSurface | null;
  closeFeedback: () => void;
}

/** Which app-level action surfaces are open. Rendered by `AppActionHost`. */
export const useAppActionStore = create<AppActionState>((set) => ({
  messageBots: null,
  closeMessageBots: () => set({ messageBots: null }),
  feedback: null,
  closeFeedback: () => set({ feedback: null }),
}));

// Unique across closes too: the Feedback dialog stays mounted and applies a
// prefill once per run, so an id must never repeat after a close.
let lastOpenId = 0;
function reopen(text: string | undefined): OpenSurface {
  lastOpenId += 1;
  return { prefill: text?.trim() ?? "", openId: lastOpenId };
}

const RUNNERS: Record<AppActionId, (context: AppActionContext) => void> = {
  "message-bots": ({ text }) => useAppActionStore.setState({ messageBots: reopen(text) }),
  feedback: ({ text }) => useAppActionStore.setState({ feedback: reopen(text) }),
  "next-active-bot": () => cycleActiveBot(1),
  "previous-active-bot": () => cycleActiveBot(-1),
  "stop-playback": stopAllPlayback,
};

/** The one entry point for every binding (button, shortcut, slash command). */
export function runAppAction(id: AppActionId, context: AppActionContext = {}): void {
  RUNNERS[id](context);
}
