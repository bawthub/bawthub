import { isMainMenuGroup } from "./types";
import type { MainMenuConfig, MainMenuEntryConfig, MainMenuItemConfig } from "./types";

/**
 * TASK-3485: Chat links only to places you chat (Text, Voice call, Avatar)
 * plus the views that review a chat (History, Turn Log). Voices, the voice
 * mixer and avatar settings are settings, so they live under Settings.
 */
export const CHAT_MODES_MIGRATION_SEEN_KEY = "migration:task-3485-chat-modes";

/** Pages that leave Chat for Settings. */
const TO_SETTINGS = new Set(["voice.voices", "voice.mixer", "avatar.animations", "avatar.bones"]);
/** Pages that leave Ops for Chat. */
const TO_CHAT = new Set(["ops.turn-logs"]);

/** Old default labels the new layout renames; an admin's own label stays. */
const RENAMES: Record<string, Record<string, string>> = {
  chat: { Conversation: "Text" },
  avatar: { Viewer: "Avatar" },
  "avatar.animations": { Avatar: "Avatar settings", "": "Avatar settings" },
};

export const VOICE_MIXER_ITEM: MainMenuItemConfig = {
  id: "main-settings-voice-mixer",
  target: { kind: "DESTINATION", destinationKey: "voice.mixer" },
  icon: "lucide:SlidersHorizontal",
  tone: "pink",
};

export const TURN_LOG_ITEM: MainMenuItemConfig = {
  id: "main-tools-turn-logs",
  target: { kind: "DESTINATION", destinationKey: "ops.turn-logs" },
  icon: "nav:NavTurnLogsIcon",
  tone: "amber",
};

function keyOf(entry: MainMenuEntryConfig): string | null {
  return !isMainMenuGroup(entry) && entry.target.kind === "DESTINATION" ? entry.target.destinationKey : null;
}

function renamed(entry: MainMenuItemConfig): MainMenuItemConfig {
  const key = keyOf(entry);
  const map = key ? RENAMES[key] : undefined;
  const next = map?.[entry.label?.trim() ?? ""];
  return next ? { ...entry, label: next } : entry;
}

/** Remove matching pages from a section's list (groups included), collecting them. */
function take(children: MainMenuEntryConfig[], keys: Set<string>, out: MainMenuItemConfig[]): MainMenuEntryConfig[] {
  return children.flatMap((child): MainMenuEntryConfig[] => {
    if (isMainMenuGroup(child)) return [{ ...child, children: take(child.children, keys, out) as MainMenuItemConfig[] }];
    const key = keyOf(child);
    if (key && keys.has(key)) { out.push(child); return []; }
    return [child];
  });
}

function hasKey(entries: readonly MainMenuEntryConfig[], key: string): boolean {
  return entries.some((entry) => keyOf(entry) === key || hasKey(isMainMenuGroup(entry) ? entry.children : entry.children ?? [], key));
}

/**
 * Bring a main menu to the Chat-modes layout. Pure and idempotent. Moves
 * happen only between a Chat, Ops and Settings top item present in the bar;
 * without a destination section the page stays where it is.
 */
export function chatModesLayout(menu: MainMenuConfig): MainMenuConfig {
  const top = (key: string) => menu.items.find((entry): entry is MainMenuItemConfig => keyOf(entry) === key && !entry.hidden)
    ?? menu.items.find((entry): entry is MainMenuItemConfig => keyOf(entry) === key);
  const chat = top("chat");
  const ops = top("ops");
  const settings = top("settings");
  const toSettings: MainMenuItemConfig[] = [];
  const toChat: MainMenuItemConfig[] = [];
  const items = menu.items.map((entry) => {
    if (isMainMenuGroup(entry) || !entry.children?.length) return entry;
    if (entry === chat && settings) return { ...entry, children: take(entry.children, TO_SETTINGS, toSettings) };
    if (entry === ops && chat) return { ...entry, children: take(entry.children, TO_CHAT, toChat) };
    return entry;
  });
  const mixerMissing = settings && !hasKey(menu.items, "voice.mixer");
  const next = items.map((entry) => {
    if (isMainMenuGroup(entry)) return entry;
    let children = entry.children;
    if (entry.id === chat?.id && toChat.length) children = [...(children ?? []), ...toChat];
    // Turn Log reviews a chat turn; a menu without it anywhere gets it in Chat.
    if (entry.id === chat?.id && !toChat.length && !hasKey(menu.items, "ops.turn-logs")) children = [...(children ?? []), { ...TURN_LOG_ITEM }];
    if (entry.id === settings?.id && (toSettings.length || mixerMissing)) {
      const added = [...toSettings];
      if (mixerMissing) {
        const voices = added.findIndex((page) => keyOf(page) === "voice.voices");
        added.splice(voices >= 0 ? voices + 1 : added.length, 0, { ...VOICE_MIXER_ITEM });
      }
      children = [...(children ?? []), ...added];
    }
    // The mixer sits right after Voices when both are in Settings' list.
    if (entry.id === settings?.id && children) {
      const mixer = children.findIndex((child) => keyOf(child) === "voice.mixer");
      const voices = children.findIndex((child) => keyOf(child) === "voice.voices");
      if (mixer >= 0 && voices >= 0 && mixer !== voices + 1) {
        const list = [...children];
        const [moved] = list.splice(mixer, 1);
        list.splice(list.findIndex((child) => keyOf(child) === "voice.voices") + 1, 0, moved!);
        children = list;
      }
    }
    const relabel = (list: MainMenuEntryConfig[]): MainMenuEntryConfig[] => list.map((child) =>
      isMainMenuGroup(child) ? { ...child, children: relabel(child.children) as MainMenuItemConfig[] } : renamed(child));
    return children ? { ...entry, children: relabel(children) } : entry;
  });
  const changed = JSON.stringify(next) !== JSON.stringify(menu.items);
  return changed ? { ...menu, items: next } : menu;
}
