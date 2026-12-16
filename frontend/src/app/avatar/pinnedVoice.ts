/**
 * Which bot the avatar page shows, and whether a pinned chat pane owns its
 * conversation, composer and voice engine (TASK-3272/3273).
 *
 * The pinned pane only owns them when it is the active bot's chat. During a
 * call the active bot is the call's bot; if the pin points elsewhere, the
 * avatar keeps its own engine for the call bot, so exactly one listener
 * speaks that bot's replies.
 */
export function avatarVoiceOwner(opts: {
  callBot: string | null | undefined;
  pinnedBot: string | null | undefined;
  pinnedChat: boolean;
  selectedBot: string;
}): { activeBot: string; paneOwnsVoice: boolean } {
  const { callBot, pinnedBot, pinnedChat, selectedBot } = opts;
  const activeBot = callBot || (pinnedChat && pinnedBot ? pinnedBot : selectedBot);
  return { activeBot, paneOwnsVoice: pinnedChat && !!pinnedBot && pinnedBot === activeBot };
}
