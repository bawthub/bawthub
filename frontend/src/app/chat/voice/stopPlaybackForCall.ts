/**
 * A call owns the audio route. Stop every chat playback before the call opens
 * the mic: if a reply is still playing when capture starts, Android moves
 * Bluetooth headphones to the narrowband call profile while the media stream
 * holds the route, and the mic gets no input until playback is stopped by
 * hand (TASK-2937).
 */
import { stopAuditions } from "@/app/voiceCatalog/useVoiceAudition";
import { releaseResponseAudio } from "../responseAudio/responseAudioStore";
import { useVoicePlaybackStore } from "./voicePlaybackStore";

export function stopPlaybackForCall(): void {
  const { stream, bubble } = useVoicePlaybackStore.getState();
  for (const player of [...Object.values(stream), ...Object.values(bubble)]) {
    if (player.active) player.stop();
  }
  releaseResponseAudio();
  stopAuditions();
}
