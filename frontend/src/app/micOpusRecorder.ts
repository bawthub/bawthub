import OpusRecorder from "opus-recorder";
import { chosenMic } from "./audioDevices";
import { inNativeShell } from "./nativeShell/nativeShell";

/** The call/dictation mic track constraints (getUserMedia `audio`). */
export const micTrackConstraints = (deviceId: ConstrainDOMString): MediaTrackConstraints => ({
  deviceId,
  echoCancellation: true,
  // TASK-2744: suppress steady background (TV, fans) before STT.
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
});

/**
 * What desktop Chromium (Chrome, Edge, Brave, WebView2) calls the system's own
 * choices. Windows has a separate default for communications, the one call apps
 * use, so it comes first; other systems list only "default".
 */
const SYSTEM_INPUTS = ["communications", "default"];
const namesSystemInputs = () =>
  /Chrome\//.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent) && !inNativeShell();

/**
 * Open the mic for a call, dictation or the permission probe: the mic
 * the user picked, else the system's mic for calls; or one input by id.
 *
 * Desktop Chromium must be asked for the system's device exactly: it keeps its
 * own mic ranking, which beats an `ideal` request, so the mic a call opened
 * depended on the browser, not on the system setting (TASK-3798). Everywhere
 * else, and when no exact request opens, "default" is only a hint. Android stays
 * a hint because Telecom or Chrome picks the call's route there.
 * A chosen input is always `exact`: Chrome on Android treated `ideal` as a
 * hint and still opened "Default" (Fold, TASK-2947).
 */
export async function openMicStream(inputDeviceId?: string): Promise<MediaStream> {
  const open = (deviceId: ConstrainDOMString) =>
    navigator.mediaDevices.getUserMedia({ audio: micTrackConstraints(deviceId) });
  if (inputDeviceId) return open({ exact: inputDeviceId });
  const picked = chosenMic();
  for (const input of [...(picked ? [picked.id] : []), ...(namesSystemInputs() ? SYSTEM_INPUTS : [])]) {
    try {
      return await open({ exact: input });
    } catch (error) {
      // A refused permission is an answer; asking again would prompt twice.
      if ((error as Error)?.name === "NotAllowedError") throw error;
    }
  }
  return open({ ideal: "default" });
}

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
  /** Record this node (a call's own mic source) instead of opening the mic. */
  sourceNode?: AudioNode,
): OpusRecorder => {
  // Target roughly 40 ms desktop / 80 ms mobile capture buffers, rounded to
  // a size accepted by ScriptProcessor. Opus page timing is set separately.
  const recorder = new OpusRecorder({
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
  if (!sourceNode) {
    // The library would open the mic with one fixed request; ours can fall back.
    recorder.initSourceNode = async () => {
      const stream = recorder.stream = await openMicStream();
      recorder.sourceNode = recorder.audioContext.createMediaStreamSource(stream);
    };
  }
  return recorder;
};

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
