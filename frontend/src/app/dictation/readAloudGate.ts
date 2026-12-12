/**
 * Dictation never transcribes the app's own read-aloud (TASK-3097). In the
 * phone app the recognizer is Android's SpeechRecognizer, which records in
 * another process with no echo cancellation against the WebView's playback,
 * so a reply read over the speaker was typed into the composer. Starting
 * dictation stops any read-aloud; mid-dictation, auto-voice on a reply is
 * silenced, and a read-aloud the user taps ends the dictation.
 */
import { useVoicePlaybackStore } from "../chat/voice/voicePlaybackStore";
import { stopResponseAudioForDictation, useResponseAudio } from "../chat/responseAudio/responseAudioStore";

type Player = { active: boolean; stop: () => void };
type Players = { stream: Record<string, Player>; bubble: Record<string, Player> };

export function stopAllVoice(s: Players): void {
  for (const p of [...Object.values(s.stream), ...Object.values(s.bubble)]) if (p.active) p.stop();
}

/** Read-alouds the user starts: each message bubble's, and saved replay. */
function userReads(): Set<string> {
  const on = new Set<string>();
  for (const [bot, p] of Object.entries(useVoicePlaybackStore.getState().bubble)) if (p.active) on.add(`bubble:${bot}`);
  if (useResponseAudio.getState().playing) on.add("saved");
  return on;
}

/**
 * Stops all read-aloud now. Until the returned unsubscribe is called:
 * auto-voice on an incoming reply is stopped whenever it shows as active and
 * never ends the dictation (dictation wins); a read-aloud the user starts
 * (a message's read-aloud or saved replay) calls [onPlayback] once so the
 * dictation ends. Starts are per player, so one player still reporting
 * active (winding down from the stop) can't hide another one starting.
 */
export function gateDictationOnReadAloud(onPlayback: () => void): () => void {
  stopAllVoice(useVoicePlaybackStore.getState());
  stopResponseAudioForDictation();
  let playing = userReads();
  let fired = false;
  const check = () => {
    for (const p of Object.values(useVoicePlaybackStore.getState().stream)) if (p.active) p.stop();
    const now = userReads();
    const started = [...now].some((k) => !playing.has(k));
    playing = now;
    if (fired || !started) return;
    fired = true;
    onPlayback();
  };
  const offVoice = useVoicePlaybackStore.subscribe(check);
  const offSaved = useResponseAudio.subscribe(check);
  return () => { offVoice(); offSaved(); };
}
