/**
 * Which voice audio is playing, per bot (TASK-1702). Two independent players
 * publish here: the streaming turn voice (ChatVoiceEngine) and bubble
 * read-aloud (useManualSpeak); a reply being replayed counts too, playing or
 * paused (TASK-4196). The composer Stop button and the `...` menu
 * voice section read it, so neither needs to own a player.
 */
import { create } from "zustand";
import { stopReplay, useResponseAudio } from "../responseAudio/responseAudioStore";
import type { StreamingVoiceStatus } from "../useStreamingVoice";

export interface VoicePlayer {
  active: boolean;
  stop: () => void;
  /** TASK-3667: bubble read-aloud is audible now (not just loading), and the
   * shared output analyser, so the composer's speaking line follows it too. */
  speaking?: boolean;
  getAnalyser?: () => AnalyserNode | null;
}

export interface StreamingVoicePlayer extends VoicePlayer {
  /** Unlock the AudioContext from inside a user gesture. */
  prime: () => void;
  status: StreamingVoiceStatus;
  error: string | null;
  /** Audio is draining now (estimated; can flicker on a late frame). */
  speaking: boolean;
  /** The player's output analyser, for lip sync (avatar page, TASK-3273). */
  getAnalyser: () => AnalyserNode | null;
  /** Words of the current reply heard so far, for subtitles. */
  getSpokenText: () => string | null;
}

interface VoicePlaybackState {
  stream: Record<string, StreamingVoicePlayer>;
  bubble: Record<string, VoicePlayer>;
  setStream: (bot: string, player: StreamingVoicePlayer | null) => void;
  setBubble: (bot: string, player: VoicePlayer | null) => void;
}

function put<T>(map: Record<string, T>, key: string, value: T | null): Record<string, T> {
  const next = { ...map };
  if (value) next[key] = value;
  else delete next[key];
  return next;
}

export const useVoicePlaybackStore = create<VoicePlaybackState>((set) => ({
  stream: {},
  bubble: {},
  setStream: (bot, player) => set((s) => ({ stream: put(s.stream, bot, player) })),
  setBubble: (bot, player) => set((s) => ({ bubble: put(s.bubble, bot, player) })),
}));

type PlaybackSlice = Pick<VoicePlaybackState, "stream" | "bubble">;

export function isVoicePlaying(state: PlaybackSlice, bot: string): boolean {
  return !!state.stream[bot]?.active || !!state.bubble[bot]?.active;
}

/** Stop everything a bot is saying. */
export function stopVoice(state: PlaybackSlice, bot: string): void {
  if (state.stream[bot]?.active) state.stream[bot].stop();
  if (state.bubble[bot]?.active) state.bubble[bot].stop();
  stopReplay(bot);
}

export function useVoicePlaying(bot: string): boolean {
  const replaying = useResponseAudio((s) => s.activeId !== null && s.activeBot === bot);
  return useVoicePlaybackStore((s) => isVoicePlaying(s, bot)) || replaying;
}
