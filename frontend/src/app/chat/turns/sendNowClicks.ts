import { create } from "zustand";
import { capEntries } from "@/lib/capEntries";
import type { InterBotDeliveryEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";

/**
 * TASK-4824: what became of a Send now, for any queued message, whoever wrote it.
 *
 * A click only asks. "sent" is the server saying the running reply took the
 * message; "refused" leaves it queued as it was. This outlives the queued entry,
 * since the message then shows inside the reply with what happened to it.
 */
export interface SendNowClick {
  botId: string;
  deliveryId: string;
  state: "sending" | "refused" | "sent";
  /** Why not, in words, when refused. */
  text?: string;
  /** The turns running at the click. Once none is, the click has no more to say. */
  turnIds: string[];
  /** It left the queue for the running turn. */
  steering?: boolean;
}

export const STILL_QUEUED = "This reply can't take a message right now. It's still queued.";
/** Clicks that settled go first when there are many. */
const MAX_CLICKS = 200;

interface SendNowState {
  clicks: Record<string, SendNowClick>;
  begin: (messageId: string, botId: string, deliveryId: string) => void;
  refuse: (messageId: string, deliveryId: string, text: string) => void;
  clear: (messageId: string, deliveryId: string) => void;
}

export const useSendNowClicks = create<SendNowState>((set) => {
  const change = (messageId: string, deliveryId: string, next: (prior: SendNowClick) => SendNowClick | null) => set((store) => {
    const prior = store.clicks[messageId];
    if (prior?.deliveryId !== deliveryId) return store;
    const clicks = { ...store.clicks };
    const click = next(prior);
    if (click) clicks[messageId] = click;
    else delete clicks[messageId];
    return { clicks };
  });
  return {
    clicks: {},
    begin: (messageId, botId, deliveryId) => set((store) => ({ clicks: capEntries({ ...store.clicks,
      [messageId]: { botId, deliveryId, state: "sending", turnIds: useChatStore.getState().activeTurnsByBot[botId] ?? [] },
    }, MAX_CLICKS, (click) => click.state === "sending") })),
    refuse: (messageId, deliveryId, text) => change(messageId, deliveryId, (prior) => ({ ...prior, state: "refused", steering: false, text })),
    clear: (messageId, deliveryId) => change(messageId, deliveryId, () => null),
  };
});

/** The delivery's own events settle the click, never the click itself. */
export function applySendNowLifecycle(event: InterBotDeliveryEvent): void {
  const { clicks } = useSendNowClicks.getState();
  const found = Object.entries(clicks).find(([, click]) => click.deliveryId === event.delivery_id);
  if (!found) return;
  const [messageId, click] = found;
  const put = (next: SendNowClick) => useSendNowClicks.setState({ clicks: { ...useSendNowClicks.getState().clicks, [messageId]: next } });
  const clear = () => useSendNowClicks.getState().clear(messageId, event.delivery_id);
  if (event.status === "QUEUED") {
    if (click.state !== "sending") return;
    if (event.delivery_mode === "steer_rejected") useSendNowClicks.getState().refuse(messageId, event.delivery_id, STILL_QUEUED);
    // Back in the queue for another reason: it is offered again.
    else if (click.steering) clear();
  } else if (event.status === "STEERING") {
    if (click.state === "sending" && !click.steering) put({ ...click, steering: true });
  } else if (event.status === "DELIVERED" && event.delivery_mode === "steer" && !event.steer_uncertain) {
    // Already on its way when the click was refused: the click didn't send it.
    if (click.state === "sending") put({ ...click, state: "sent" });
    else if (click.state === "refused") clear();
  } else clear();
}

/** The click on this message, while it still says something true. */
export function useSendNowClick(messageId: string | undefined): SendNowClick | undefined {
  const click = useSendNowClicks((store) => messageId ? store.clicks[messageId] : undefined);
  const over = useChatStore((store) => !!click && click.state !== "sent" && click.turnIds.length > 0
    && !click.turnIds.some((id) => store.activeTurnsByBot[click.botId]?.includes(id)));
  return over ? undefined : click;
}
