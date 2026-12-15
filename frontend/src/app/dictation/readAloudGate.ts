/**
 * Dictation never transcribes the app's own read-aloud (TASK-3097). In the
 * phone app the recognizer is Android's SpeechRecognizer, which records in
 * another process with no echo cancellation against the WebView's playback,
 * so a reply read over the speaker was typed into the composer. Starting
 * dictation stops any read-aloud the user started. A reply's auto-voice is
 * paused, never stopped (TASK-3244): stopping cancelled the server turn, so
 * the rest of the reply was never spoken. Paused, its audio keeps arriving
 * and queues, and it resumes at the same word when dictation ends. A
 * read-aloud the user taps ends the dictation.
 */
import { useVoicePlaybackStore } from "../chat/voice/voicePlaybackStore";
import { setLivePaused, stopResponseAudioForDictation, useResponseAudio } from "../chat/responseAudio/responseAudioStore";

/** Read-alouds the user starts: each message bubble's, and saved replay. */
function userReads(): Set<string> {
  const on = new Set<string>();
  for (const [bot, p] of Object.entries(useVoicePlaybackStore.getState().bubble)) if (p.active) on.add(`bubble:${bot}`);
  if (useResponseAudio.getState().playing) on.add("saved");
  return on;
}

/**
 * Stops read-alouds the user started and pauses the live reply. Until the
 * returned unsubscribe is called: a reply that starts speaking is paused too
 * and never ends the dictation (dictation wins); a read-aloud the user starts
 * (a message's read-aloud or saved replay) calls [onPlayback] once so the
 * dictation ends. Starts are per player, so one player still reporting
 * active (winding down from the stop) can't hide another one starting.
 * Unsubscribing resumes the reply unless the user had paused it already.
 */
export function gateDictationOnReadAloud(onPlayback: () => void): () => void {
  for (const p of Object.values(useVoicePlaybackStore.getState().bubble)) if (p.active) p.stop();
  stopResponseAudioForDictation();
  const userPaused = useResponseAudio.getState().livePaused;
  let gated = true;
  const pauseLive = () => {
    const s = useResponseAudio.getState();
    if (gated && !userPaused && s.liveActive && !s.livePaused) setLivePaused(true);
  };
  pauseLive();
  let playing = userReads();
  let fired = false;
  const check = () => {
    pauseLive();
    const now = userReads();
    const started = [...now].some((k) => !playing.has(k));
    playing = now;
    if (fired || !started) return;
    fired = true;
    onPlayback();
  };
  const offVoice = useVoicePlaybackStore.subscribe(check);
  const offSaved = useResponseAudio.subscribe(check);
  return () => {
    gated = false;
    offVoice();
    offSaved();
    if (!userPaused && useResponseAudio.getState().livePaused) setLivePaused(false);
  };
}
