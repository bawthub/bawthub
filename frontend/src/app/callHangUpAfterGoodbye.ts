/**
 * TASK-4660: the caller asked the bot to hang up. The call ends as if they had
 * tapped End, once the bot's goodbye has been heard. If they say anything but a
 * goodbye of their own first, the call stays on and those words go to the bot.
 */
import { hangUpCall } from "./callHangUp";
import { useVoiceCallControls } from "./voiceCallControls";

export interface HangUpTimes {
  /** The reply is over and nothing more is heard: this long, then hang up. */
  settle: number;
  /** Asked for when no reply was running: a goodbye may still be on its way. */
  first: number;
  /** The bot says nothing but its turn goes on (it works on something): hang up anyway. */
  silent: number;
}
const TIMES: HangUpTimes = { settle: 600, first: 3000, silent: 10_000 };

const GOODBYE = /^(?:(?:ok(?:ay)?|al(?:right|l right)|yes|yeah|yep|sure|great|cool|perfect|thanks?(?: you)?|(?:good ?)?bye|good ?night|see (?:you|ya)|(?:talk|speak)(?: to (?:you|ya))?|later|soon|tomorrow|you too|take care|hang up|now|then)(?: |$))+$/;

/** Words that only say goodbye back ("Okay, bye Ada!"). */
export function isGoodbye(words: string, botName = ""): boolean {
  const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const name = plain(botName);
  const said = ` ${plain(words)} `;
  return GOODBYE.test((name ? said.replaceAll(` ${name} `, " ") : said).trim());
}

const store = useVoiceCallControls;
let stopWaiting: (() => void) | null = null;

export function hangUpAfterGoodbye(bot: string, times: HangUpTimes = TIMES): void {
  stopWaiting?.();
  const atFirst = store.getState();
  /** The words that asked may still be on screen. */
  const asked = atFirst.liveUserText;
  let replied = atFirst.localControls?.conversationPhase !== "listening";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waitingFor: number | null = null;

  const stop = () => {
    clearTimeout(timer);
    off();
    if (stopWaiting === stop) stopWaiting = null;
  };
  const hangUp = () => {
    stop();
    const state = store.getState();
    if (newWords(state.liveUserText, asked)) {
      // Their goodbye, which must not end up in the message box as unsent words.
      state.localControls?.cancelPending();
      state.setPendingSubmit(null);
      state.clearLiveUserText();
    }
    hangUpCall();
  };
  const look = () => {
    const state = store.getState();
    const call = state.localControls;
    if (!call?.inCall || call.callBot !== bot || state.ending) return stop();
    const words = newWords(state.liveUserText, asked);
    const goodbye = !!words && isGoodbye(words, call.botLabel);
    if (words && !goodbye) return stop();
    if (call.conversationPhase !== "listening") replied = true;
    const wait = state.botHeard ? null
      : goodbye ? times.settle
        : call.conversationPhase !== "listening" ? times.silent
          : replied ? times.settle : times.first;
    if (wait === waitingFor) return;
    waitingFor = wait;
    clearTimeout(timer);
    if (wait !== null) timer = setTimeout(hangUp, wait);
  };
  const off = store.subscribe(look);
  stopWaiting = stop;
  look();
}

/** What was said since, or "" for sounds that aren't words. */
function newWords(live: string, before: string): string {
  const since = before && live.startsWith(before) ? live.slice(before.length) : live;
  return /\p{L}/u.test(since) && !before.includes(since.trim()) ? since.trim() : "";
}
