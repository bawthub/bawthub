import { desktopChooseBot } from "@/lib/desktopMode";
import { isAvatarRoute } from "./avatarPane";
import { forgetRefusal, refuseSwitch, useVoiceCallControls, type SwitchRefused } from "../voiceCallControls";

/**
 * TASK-4740: a bot picked in the desktop window's bar. During a call the call
 * goes to it, and the window shows it once it has (useChatFollowsCall), so the
 * avatar is always the bot that hears and speaks.
 */
export function pickOverlayBot(bot: string, show: (bot: string) => void = desktopChooseBot): void {
  forgetRefusal();
  const { controls, startPressed, startRequested, ending } = useVoiceCallControls.getState();
  if (!ending && controls?.inCall) {
    if (bot === controls.callBot) show(bot);
    controls.switchBot(bot); // the call's own bot takes back an earlier pick
  } else if (!ending && (startPressed || startRequested || controls?.isStarting)) {
    refuseSwitch(bot, "connecting");
  } else show(bot);
}

let picked: string | null = null;

/**
 * TASK-4991: a bot picked in the browser. The avatar page always shows the
 * call's bot, so there a pick moves the call as in the desktop window; `show`
 * runs only when nothing has to move first. Any other page just shows the bot.
 */
export function pickBot(pathname: string, bot: string, show: (bot: string) => void): void {
  if (!isAvatarRoute(pathname)) {
    show(bot);
    return;
  }
  picked = bot;
  pickOverlayBot(bot, (b) => {
    picked = null;
    show(b);
  });
}

/** The call moved to `bot`: whether that was picked by hand here. Asked once per move. */
export function takePickedBot(bot: string): boolean {
  const byHand = picked === bot;
  picked = null;
  return byHand;
}

export function switchRefusedText({ reason }: SwitchRefused, name: string, onCall: string): string {
  // Past tense: a call often connects within half a second, and this stays up long enough to read.
  if (reason === "connecting") return `The call wasn't ready yet. Pick ${name} again in a moment.`;
  const still = onCall ? ` You're still talking to ${onCall}.` : "";
  return reason === "bot_unavailable" ? `${name} can't take calls right now.${still}` : `Couldn't switch to ${name}.${still} Try again.`;
}
