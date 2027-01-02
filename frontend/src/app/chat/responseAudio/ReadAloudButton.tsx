/**
 * A reply's speaker (TASK-4196). Idle it reads the reply's final answer aloud; while the reply
 * is read it is Pause or Continue, inside a ring that fills as it goes. Left and
 * Right on it go by sentence (`ReplyReader`). Stopping is the composer's job.
 */
import { useContext, useEffect } from "react";
import { Loader2, Pause, Play, Volume2 } from "lucide-react";
import { isBawthubLine } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { outsideAiAllowed } from "../../nativeShell/outsideAi";
import { useManualSpeakContext } from "../useManualSpeak";
import { hasSavedAudio, liveReplyKey, replyPhase } from "./responseAudioInfo";
import { answerStart, FinalAnswerContext } from "./finalAnswer";
import { useReplyProgress } from "./replyReader";
import { playResponseAudio, playsKeptClip, readRefusedForCall, toggleReply, useResponseAudio } from "./responseAudioStore";
import { reconcileHistoryAudio } from "./historyAudio";

/** What a reply's audio goes by: its own id once saved, its prompt's until then. */
const audioIdOf = (message: Message) => message.id || liveReplyKey(message.replyToMessageId);

/** Seconds left of a reply that is being read, when its length is known. */
export function useReadingLeft(message: Message): number | null {
  const id = audioIdOf(message);
  const reading = useResponseAudio((s) => replyPhase(s, id) !== "idle");
  return useReplyProgress((s) => (reading && s.id === id ? s.leftSec : null));
}

export function ReadAloudButton({ message, bot }: { message: Message; bot: string }) {
  const manualSpeak = useManualSpeakContext();
  const getAnswer = useContext(FinalAnswerContext);
  const { id: messageId, responseAudio } = message;
  useEffect(() => {
    if (messageId && responseAudio) reconcileHistoryAudio(messageId, responseAudio);
  }, [messageId, responseAudio]);

  // TASK-2671: a running reply has no saved id, so its read is keyed by its
  // prompt, and keeps that key while that read lasts.
  const id = audioIdOf(message);
  const liveKey = liveReplyKey(message.replyToMessageId);
  const { speakingId, loadingId, errorId } = manualSpeak;
  const speakKey = liveKey && [speakingId, loadingId, errorId].includes(liveKey) ? liveKey : id;
  const phase = useResponseAudio((s) => replyPhase(s, id));
  // TASK-2746: a finished recording is replayed; anything else is spoken anew.
  const recorded = useResponseAudio((s) => !!messageId
    && (hasSavedAudio(s.byId[messageId] ?? responseAudio) || playsKeptClip(s, messageId, s.byId[messageId])));
  const share = useReplyProgress((s) => (phase !== "idle" && s.id === id ? s.share : 0));

  if (!id || !speakKey) return null;
  const reading = phase !== "idle";
  if (!reading && !recorded && !(manualSpeak.available && message.content)) return null;
  if (isBawthubLine(message.author)) {
    // The bot's voice never reads what BawtHub wrote (TASK-4791). The slot stays,
    // so Fold and Delete sit where they do on every other reply.
    const unavailable = "Read aloud unavailable for BawtHub notices";
    return (
      <button type="button" disabled title={unavailable} aria-label={unavailable}
        className="p-0.5 rounded text-white/25 cursor-not-allowed">
        <Volume2 className="h-4 w-4" />
      </button>
    );
  }
  const loading = !reading && (loadingId === speakKey || speakingId === speakKey);
  const failed = !reading && errorId === speakKey;
  const label = phase === "playing" ? "Pause" : phase === "paused" ? "Continue" : loading ? "Loading voice…" : "Read aloud";
  const Icon = phase === "playing" ? Pause : Play;

  return (
    <button
      type="button"
      data-read-aloud={id}
      onClick={() => {
        if (reading) toggleReply(id, bot);
        else if (loading) manualSpeak.stop();
        else if (!recorded) {
          // A live read uses the text present at the tap.
          const answer = getAnswer?.();
          const speak = () => {
            if (answer?.bubble) manualSpeak.speak(speakKey, answer.text, { bubble: answer.bubble, word: 0 });
            else manualSpeak.speak(speakKey, message.content);
          };
          // TASK-4766: the voice can be an outside company's, so the iPhone app asks first.
          if (outsideAiAllowed(speak)) speak();
        } else if (!readRefusedForCall()) {
          if (speakingId || loadingId) manualSpeak.stop();
          const answer = getAnswer?.();
          void playResponseAudio(id, bot, answer?.bubble ? (words, duration) => answerStart(answer, words, duration) : undefined);
        }
      }}
      className={`relative p-0.5 rounded transition-colors ${
        failed
          ? "text-red-400/80 hover:text-red-300"
          : reading || loading
            ? "text-cyan-300 hover:text-cyan-200"
            : "text-white/60 hover:bg-white/[0.08] hover:text-white"
      }`}
      title={failed ? "Voice error — tap to retry" : reading ? `${label} (← → by sentence)` : label}
      aria-label={label}
      aria-busy={loading}
      aria-keyshortcuts={reading ? "ArrowLeft ArrowRight" : undefined}
    >
      {reading ? (
        <>
          <svg viewBox="0 0 28 28" aria-hidden="true" className="absolute inset-0 !size-7 -rotate-90 fill-none [stroke-width:2]">
            <circle cx="14" cy="14" r="12" className="stroke-white/[0.16]" />
            {share > 0 && <circle cx="14" cy="14" r="12" pathLength={100} strokeDasharray={`${share * 100} 100`} strokeLinecap="round" className="stroke-current" />}
          </svg>
          <Icon className="!size-3 fill-current" />
        </>
      ) : loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Volume2 className="h-4 w-4" />}
    </button>
  );
}
