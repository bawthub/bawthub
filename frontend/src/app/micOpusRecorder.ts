import OpusRecorder from "opus-recorder";

/** The call/dictation mic track constraints (getUserMedia `audio`). */
export const micTrackConstraints = (inputDeviceId = "default"): MediaTrackConstraints => ({
  // Pin to the OS-default input. Without this, Chromium on Windows
  // occasionally binds AEC-enabled streams to a different physical
  // endpoint than the user's chosen default mic, landing on a silent
  // "bare" endpoint. `ideal: "default"` is a Chromium-recognized alias for
  // the OS default device; other browsers fall back to normal selection.
  // A chosen Bluetooth input must be `exact`: Chrome on Android treated
  // `ideal` as a hint and still opened "Default" (Fold, TASK-2947).
  deviceId: inputDeviceId === "default" ? { ideal: "default" } : { exact: inputDeviceId },
  echoCancellation: true,
  // TASK-2744: suppress steady background (TV, fans) before STT.
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
});

/**
 * The one browser-mic → Ogg/opus recorder setup, shared by voice calls
 * (useAudioProcessor) and dictation (useDictation, TASK-1003). The backend's
 * OpusInput decoder (bawthub/stt/opus_input.py) expects exactly this stream.
 *
 * @param sampleRate the page's AudioContext rate; buffer sizes scale with it.
 */
export const createMicOpusRecorder = (
  sampleRate: number,
  mobileOptimized: boolean,
  /** TASK-2947: a specific input (an Android call's Bluetooth mic); default otherwise. */
  inputDeviceId = "default",
  /** TASK-3383: record this node (the phone app's native mic) instead of getUserMedia. */
  sourceNode?: AudioNode,
): OpusRecorder =>
  // Target roughly 40 ms desktop / 80 ms mobile capture buffers, rounded to
  // a size accepted by ScriptProcessor. Opus page timing is set separately.
  new OpusRecorder({
    // opus-recorder passes this as getUserMedia({ audio: mediaTrackConstraints }),
    // so it must be the audio track constraints themselves. Wrapping them in
    // another `{ audio: … }` silently disabled AEC/NS/AGC (TASK-2884).
    mediaTrackConstraints: micTrackConstraints(inputDeviceId),
    // TASK-3385: the call passes a source on its own AudioContext, so the
    // encoder hears exactly what the call's meter hears (no second context).
    ...(sourceNode ? { sourceNode } : {}),
    encoderPath: "/encoderWorker.min.js",
    // ScriptProcessor requires a power of two in [256, 16384]. Scaling the
    // desired duration directly gives invalid sizes at 44.1/48 kHz.
    bufferLength: Math.min(16384, Math.max(256, 2 ** Math.round(
      Math.log2(((mobileOptimized ? 1920 : 960) * sampleRate) / 24000),
    ))),
    encoderFrameSize: 20,
    encoderSampleRate: 24000,
    maxFramesPerPage: mobileOptimized ? 4 : 2,
    numberOfChannels: 1,
    recordingGain: 1,
    resampleQuality: mobileOptimized ? 0 : 3,
    encoderComplexity: 0,
    encoderApplication: 2049,
    streamPages: true,
  });

/**
 * Stop recording AND release the mic. opus-recorder.stop() does NOT reliably
 * release the getUserMedia tracks on iOS, leaving the mic held so the next
 * session can't acquire it (mic works once, then dead until the app is
 * killed). Stop them explicitly.
 */
export const releaseMicOpusRecorder = async (recorder: OpusRecorder): Promise<void> => {
  let stopped: Promise<void> | undefined;
  try {
    stopped = recorder.stop();
  } catch {
    // best-effort
  }
  try {
    recorder.stream?.getTracks().forEach((t) => t.stop());
  } catch {
    // best-effort
  }
  try {
    await stopped;
  } catch {
    // A failed encoder must not prevent resource cleanup.
  }
};
