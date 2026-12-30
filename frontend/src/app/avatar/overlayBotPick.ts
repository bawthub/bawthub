import { desktopChooseBot } from "@/lib/desktopMode";
import { forgetRefusal, refuseSwitch, useVoiceCallControls, type SwitchRefused } from "../voiceCallControls";

/**
 * TASK-4740: a bot picked in the desktop window's bar. During a call the call
 * goes to it, and the window shows it once it has (useChatFollowsCall), so the
 * avatar is always the bot that hears and speaks.
 */
export function pickOverlayBot(bot: string, show: (bot: string) => void = desktopChooseBot): void {
  forgetRefusal();
  const { controls, startRequested, ending } = useVoiceCallControls.getState();
  if (!ending && controls?.inCall) {
    if (bot === controls.callBot) show(bot);
    controls.switchBot(bot); // the call's own bot takes back an earlier pick
  } else if (!ending && (startRequested || controls?.isStarting)) {
    refuseSwitch(bot, "connecting");
  } else show(bot);
}

export function switchRefusedText({ reason }: SwitchRefused, name: string, onCall: string): string {
  if (reason === "connecting") return `The call is still connecting. Pick ${name} again in a moment.`;
  const still = onCall ? ` You're still talking to ${onCall}.` : "";
  return reason === "bot_unavailable" ? `${name} can't take calls right now.${still}` : `Couldn't switch to ${name}.${still} Try again.`;
}
