import { LOOK_AT_PREF_KEY } from "./lookAt";
import { ACCOUNT_PREF_KEYS, timelineRangePrefKey } from "./prefKeys";

/** Saved lists, per-bot maps and single picks made of bot IDs. */
const BOT_IDS = [
  ACCOUNT_PREF_KEYS.selectedBot, ACCOUNT_PREF_KEYS.hiddenBots, ACCOUNT_PREF_KEYS.botOrder,
  ACCOUNT_PREF_KEYS.homePinnedBots, ACCOUNT_PREF_KEYS.voiceOverrides, ACCOUNT_PREF_KEYS.voiceSpeeds,
  ACCOUNT_PREF_KEYS.streamingVoice, ACCOUNT_PREF_KEYS.shownTestBots, ACCOUNT_PREF_KEYS.avatarPins,
] as const;
/** Saved task filters: only `bot` is a bot ID. */
const BOT_FILTERS = [ACCOUNT_PREF_KEYS.allTasksView, ACCOUNT_PREF_KEYS.boardView] as const;

/** Every saved setting that can name a bot (TASK-4564). */
export const BOT_NAMING_PREF_KEYS: readonly string[] = [...BOT_IDS, ...BOT_FILTERS, LOOK_AT_PREF_KEY];

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);

/** An app path into the bot's chat, on its new ID. */
function renamedLink(link: unknown, from: string, to: string): unknown {
  if (typeof link !== "string" || !link.startsWith(`/chat/${from}`)) return link;
  const rest = link.slice(`/chat/${from}`.length);
  return rest === "" || /^[/?#]/.test(rest) ? `/chat/${to}${rest}` : link;
}

/** `value` of the saved setting `key` with the bot `from` now called `to`; the same value when nothing named it. */
export function renamedPreference(key: string, value: unknown, from: string, to: string): unknown {
  let changed = false;
  const id = (one: unknown) => {
    if (one !== from) return one;
    changed = true;
    return to;
  };
  let next = value;
  if ((BOT_IDS as readonly string[]).includes(key)) {
    if (Array.isArray(value)) next = [...new Set(value.map(id))];
    else if (isObject(value)) {
      // The renamed bot's own entry wins over a leftover one under its new ID.
      next = from in value
        ? Object.fromEntries(Object.entries(value).flatMap(([k, v]) => k === to ? [] : [[id(k) as string, v]]))
        : value;
    } else next = id(value);
  } else if ((BOT_FILTERS as readonly string[]).includes(key)) {
    if (isObject(value)) next = { ...value, ...("bot" in value ? { bot: id(value.bot) } : {}) };
  } else if (key === LOOK_AT_PREF_KEY && isObject(value) && Array.isArray(value.items)) {
    next = { ...value, items: value.items.map((item: unknown) => {
      if (!isObject(item)) return item;
      const link = renamedLink(item.link, from, to);
      if (link !== item.link) changed = true;
      return { ...item, setBy: id(item.setBy), link };
    }) };
  }
  return changed ? next : value;
}

/** What changes in one person's saved settings: the new value by key, or undefined for a key that goes. */
export function renamedPreferences(saved: Fields, from: string, to: string): Fields {
  const changes: Fields = {};
  for (const key of BOT_NAMING_PREF_KEYS) {
    if (!(key in saved)) continue;
    const next = renamedPreference(key, saved[key], from, to);
    if (next !== saved[key]) changes[key] = next;
  }
  // The transcript range is saved under the bot's ID.
  const range = timelineRangePrefKey(from);
  if (range in saved) Object.assign(changes, { [range]: undefined, [timelineRangePrefKey(to)]: saved[range] });
  return changes;
}
