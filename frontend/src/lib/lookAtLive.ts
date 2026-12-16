/**
 * TASK-3335: `look_at_changed` frames carry one user's whole active "Look at"
 * list; windowRelays relays them as this window event.
 */
import type { LookAtItem } from "./lookAt";

export const LOOK_AT_CHANGED_WINDOW_EVENT = "app:look-at-changed";

export interface LookAtChangedEvent {
  user_id: string;
  at: number;
  items: LookAtItem[];
}

export function parseLookAtChanged(detail: unknown): LookAtChangedEvent | null {
  const raw = detail as { _type?: unknown; user_id?: unknown; at?: unknown; items?: unknown } | null;
  if (!raw || raw._type !== "look_at_changed" || typeof raw.user_id !== "string"
    || typeof raw.at !== "number" || !Array.isArray(raw.items)) return null;
  return { user_id: raw.user_id, at: raw.at, items: raw.items as LookAtItem[] };
}
