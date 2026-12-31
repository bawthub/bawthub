import { create } from "zustand";
import { commandNeedsArg, findAppAction, type AppActionId } from "@/lib/appActions";
import type { AppActionContext, ChatActionContext, SurfaceName } from "@/lib/appActionTypes";
import { notify } from "@/lib/notifications/notify";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { stopAllPlayback } from "../chat/voice/stopAllPlayback";
import { cycleActiveBot } from "./botCycle";
import { activeChat } from "./chatPanes";

/** An open popup. `openId` is new on every open, so opening one again starts it over with its own prefill. */
export interface OpenSurface {
  prefill: string;
  openId: number;
  /** The chat it was opened from; null for a popup opened outside one. */
  botId: string | null;
  userId: string | null;
}

interface AppActionState {
  surfaces: Partial<Record<SurfaceName, OpenSurface>>;
  close: (surface: SurfaceName) => void;
}

/** Which app-level popups are open. Rendered by `AppActionHost`. */
export const useAppActionStore = create<AppActionState>((set) => ({
  surfaces: {},
  close: (surface) => set((state) => ({ surfaces: { ...state.surfaces, [surface]: undefined } })),
}));

// Unique across closes too: the Feedback dialog stays mounted and applies a
// prefill once per run, so an id must never repeat after a close.
let lastOpenId = 0;

/** What an action can do to the app, acting for one chat's bot and user when it has one. */
export function appActionContext(chat: { botId: string; userId: string | null } | null = null): AppActionContext {
  const open = (surface: SurfaceName, prefill = "") => {
    lastOpenId += 1;
    const opened: OpenSurface = { prefill: prefill.trim(), openId: lastOpenId, botId: chat?.botId ?? null, userId: chat?.userId ?? null };
    useAppActionStore.setState((state) => ({ surfaces: { ...state.surfaces, [surface]: opened } }));
  };
  return {
    open,
    toggle: (surface) => {
      const { surfaces, close } = useAppActionStore.getState();
      if (surfaces[surface]) close(surface);
      else open(surface);
    },
    cycleBot: (step) => void cycleActiveBot(step),
    stopPlayback: () => stopAllPlayback(),
  };
}

export interface RunOptions {
  /** The words given with it, e.g. after a slash command. */
  text?: string;
  /** The picked value, for an action that takes one. */
  choice?: string;
  /** The chat it was started in; without one, the chat being used. */
  chat?: ChatActionContext;
  /** Act on this bot's open chat, or not at all. */
  botId?: string;
  /** It was accepted but didn't happen, so typed words can go back. */
  onFailed?: () => void;
}

/** The one entry point for every binding (button, shortcut, Search, slash command). False when it didn't run. */
export function runAppAction(id: AppActionId, { text = "", choice, chat, botId, onFailed }: RunOptions = {}): boolean {
  const action = findAppAction(id)!;
  const failed = (error: unknown) => {
    onFailed?.();
    if (!serverErrorAlreadyShown(error)) notify.error(error instanceof Error && error.message ? error.message : `${action.label} didn't work. Try again.`, { source: "chat" });
  };
  const refuse = (reason: string) => {
    notify.info(reason, { source: "chat", dedupeKey: `action:${id}` });
    return false;
  };
  const settle = (result: ReturnType<typeof action.run>) => {
    if (result) result.then((ok) => { if (ok === false) onFailed?.(); }, failed);
    return true;
  };
  const args = { text: text.trim(), choice };
  if (action.scope === "app") {
    const ctx = appActionContext();
    const reason = action.unavailable?.(ctx);
    return reason ? refuse(reason) : settle(action.run(ctx, args));
  }
  const ctx = chat ?? activeChat(botId);
  if (!ctx) return botId ? false : refuse("Open a chat first");
  const reason = action.unavailable?.(ctx);
  if (reason) return refuse(reason);
  if (commandNeedsArg(action.command) && !args.text && choice === undefined) {
    ctx.writeCommand(id);
    return true;
  }
  return settle(action.run(ctx, args));
}
