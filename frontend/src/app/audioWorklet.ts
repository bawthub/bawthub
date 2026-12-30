import { BUILD_ID } from "@/lib/buildId";

/**
 * Load `public/<name>.js` into the audio thread, at a URL of this build's own.
 * Browsers keep that file for an hour, so under a fixed URL a new page could run
 * the last release's player, which throws on a message it doesn't know and then
 * stays silent (TASK-4083).
 */
export const addAudioWorklet = (audioContext: AudioContext, name: string) =>
  audioContext.audioWorklet.addModule(`/${name}.js?v=${encodeURIComponent(BUILD_ID)}`);

export const getAudioWorkletNode = async (
  audioContext: AudioContext,
  name: string,
  options: AudioWorkletNodeOptions = {},
) => {
  try {
    return new AudioWorkletNode(audioContext, name, options);
  } catch {
    await addAudioWorklet(audioContext, name);
    return new AudioWorkletNode(audioContext, name, options);
  }
};
