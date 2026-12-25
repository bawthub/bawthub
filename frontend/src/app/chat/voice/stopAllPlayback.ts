/**
 * TASK-3917: the "Stop playback" action. Silences everything a bot is saying
 * on this page and whatever waits behind it, through the same stops the Stop
 * audio button and the playback queue use. Turns keep running and a call stays
 * connected; with nothing playing it does nothing.
 */
import { stopAuditions } from "@/lib/voiceCatalog/useVoiceAudition";
import { stopResponseAudioForDictation } from "../responseAudio/responseAudioStore";
import { useVoiceCallControls } from "../../voiceCallControls";
import { useVoicePlaybackStore } from "./voicePlaybackStore";

let stopShared: (() => void) | null = null;

/** VoiceCallProvider registers the stop for the output queue and voice
 * previews it owns; returns the unregister function. */
export function setSharedPlaybackStop(next: () => void): () => void {
  stopShared = next;
  return () => {
    if (stopShared === next) stopShared = null;
  };
}

export function stopAllPlayback(): void {
  // Read what is playing before the queue empties, then empty the queue first:
  // stopping a player hands the output to the next reply in line.
  const { stream, bubble } = useVoicePlaybackStore.getState();
  const players = [...Object.values(stream), ...Object.values(bubble)].filter((player) => player.active);
  stopShared?.();
  for (const player of players) player.stop();
  stopResponseAudioForDictation(); // saved replies keep their place, like Pause
  stopAuditions();
  // Only while the call's bot is heard: stopTalking also ends a reply that
  // hasn't started speaking yet.
  const call = useVoiceCallControls.getState();
  if (call.botSentence !== "") call.controls?.stopTalking();
}
