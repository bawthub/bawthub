/**
 * TASK-4564: a bot's ID changed, so what this browser keeps for it moves too:
 * pinned and split chats, unsent message text, speaker mute, prompt history,
 * and the bots picked for the phone's assistant button and the desktop avatar.
 *
 * Runs on every bot list rather than on the rename itself, so a device that
 * was off at the time catches up when it next opens.
 */
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { desktopChooseBot, getDesktopAvatarBot } from "@/lib/desktopMode";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { currentBotId, type RoutableBot } from "./(app)/(fullscreen)/_botShell/botRouteState";
import { moveRevisions } from "./(app)/(dashboard)/tools/bots/_lib/revisions";
import { useSpeakerMuteStore } from "@/lib/speakerMute";
import type { BotRecord } from "@/lib/useBots";
import { messageAuthorFromBotProfile } from "./chat/messageAuthor";
import { useChatStore } from "./chat/useChatStore";
import { useChatUiStore } from "./chat/useChatUiStore";
import { useSplitView } from "./chat/useSplitView";

/** `record` with its bot keys current, or null when none changed. A value already under the new ID stays. */
export function movedKeys<T>(record: Record<string, T>, current: (slug: string) => string): Record<string, T> | null {
  const old = Object.keys(record).filter((key) => current(key) !== key);
  if (!old.length) return null;
  const next = { ...record };
  for (const key of old) {
    const to = current(key);
    if (!(to in next)) next[to] = next[key];
    delete next[key];
  }
  return next;
}

type NamedBot = RoutableBot & Pick<BotRecord, "name" | "color" | "display_color" | "avatar" | "avatar_render">;

/** Messages already on screen show each bot's name, color and avatar as they are now, whoever changed them. */
export function showCurrentBots(bots: readonly NamedBot[]): void {
  const { bots: chats, patchAuthorPresentation } = useChatStore.getState();
  const authors = new Set(Object.values(chats).flatMap((chat) =>
    chat.messages.flatMap(({ author }) => (author?.entityType === "bot" && author.entityId ? [author.entityId] : []))));
  for (const author of authors) {
    const bot = bots.find((b) => b.slug === currentBotId(author, bots));
    if (!bot) continue;
    const { displayName, color, avatar, avatarRender } = messageAuthorFromBotProfile(bot.slug, bot);
    patchAuthorPresentation("bot", author, { displayName, color, avatar, avatarRender });
  }
}

export function followRenamedBots(bots: readonly RoutableBot[]): void {
  if (!bots.some((bot) => bot.aliases?.length)) return;
  const current = (slug: string) => currentBotId(slug, bots);

  const split = useSplitView.getState();
  const pinnedBot = split.pinnedBot && current(split.pinnedBot);
  const extraPanes = [...new Set(split.extraPanes.map(current))].filter((slug) => slug !== pinnedBot);
  const autopilotOff = [...new Set(split.autopilotOff.map(current))];
  if (JSON.stringify([pinnedBot, extraPanes, autopilotOff]) !== JSON.stringify([split.pinnedBot, split.extraPanes, split.autopilotOff])) {
    useSplitView.setState({ pinnedBot, extraPanes, autopilotOff });
  }

  // A side chat's or an opened conversation's box is the bot's ID, "#" and which one.
  const byBot = movedKeys(useChatUiStore.getState().byBot, (key) => key.replace(/^[^#]+/, current));
  if (byBot) useChatUiStore.setState({ byBot });
  const mutedByBot = movedKeys(useSpeakerMuteStore.getState().mutedByBot, current);
  if (mutedByBot) useSpeakerMuteStore.setState({ mutedByBot });
  moveRevisions(current);

  const assistant = readDevicePreference(DEVICE_PREF_KEYS.assistantBot);
  if (assistant && current(assistant) !== assistant) writeDevicePreference(DEVICE_PREF_KEYS.assistantBot, current(assistant));
  const desktop = getDesktopAvatarBot();
  if (desktop && current(desktop) !== desktop) desktopChooseBot(current(desktop));
}
