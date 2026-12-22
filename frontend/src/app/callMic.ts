/**
 * TASK-3798: a call's microphone, which can change while the call runs.
 *
 * The encoder and the level meter listen to `node`; the mic behind it is
 * swapped when the user picks another one, when the one in use is unplugged,
 * and when a picked one that was missing comes back.
 */
import { type AudioDevice, chosenMic, listAudioDevices, onAudioDevicesChange, useAudioDeviceChoice } from "./audioDevices";
import { chooseCallInputDevice, isHeadsetInput } from "./callInputDevice";
import { openMicStream } from "./micOpusRecorder";
import { startMicMeter } from "./micSignal";

export interface CallMic {
  node: GainNode;
  readonly stream: MediaStream;
  /** The mic's level now, 0–1. */
  level(): number;
  stop(): void;
}

export async function openCallMic(
  audioContext: AudioContext,
  { note, onHeadset }: { note: (fields: Record<string, unknown>) => void; onHeadset: (headset: boolean) => void },
): Promise<CallMic> {
  const node = audioContext.createGain();
  let stream: MediaStream | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  /** The pick the open mic was opened for. */
  let openedFor: AudioDevice | null = null;
  let stopped = false;

  const acquire = async (): Promise<MediaStream> => {
    const picked = openedFor = chosenMic();
    const input = await chooseCallInputDevice();
    // A picked mic beats the Bluetooth preference; openMicStream asks for it.
    const bluetooth = !picked && input.deviceId !== "default";
    note({ inputs: input.inputs, chosenInput: picked?.label ?? (bluetooth ? "bluetooth" : "default") });
    if (!bluetooth) return openMicStream();
    try {
      return await openMicStream(input.deviceId);
    } catch (error) {
      // The Bluetooth mic is requested exactly; if the phone refuses it,
      // the call still starts on the default mic.
      if (stopped) throw error;
      note({ bluetoothInputFailed: String((error as Error)?.name ?? error) });
      return openMicStream();
    }
  };

  const open = async () => {
    const next = await acquire();
    if (stopped) return release(next);
    // The old mic closes only after the new one is open: a gap would drop the phone's audio route.
    const [oldStream, oldSource] = [stream, source];
    stream = next;
    source = audioContext.createMediaStreamSource(next);
    source.connect(node);
    oldSource?.disconnect();
    release(oldStream);
    const track = next.getAudioTracks()[0];
    // Unplugged. Our own stop() doesn't fire this.
    track?.addEventListener?.("ended", () => { if (stream === next) swapIf(() => stream === next); });
    onHeadset(isHeadsetInput(track?.label));
    meter.opened(track?.label ?? "");
  };

  let last: Promise<void> = Promise.resolve();
  /** One swap at a time, each judged when its turn comes: quick picks open only the last. */
  const swapIf = (needed: () => boolean | Promise<boolean>) => {
    last = last.then(async () => {
      if (stopped || !(await needed())) return;
      try { await open(); } catch (error) { note({ micSwitchFailed: String((error as Error)?.name ?? error) }); }
    });
  };

  const meter = startMicMeter(audioContext, node);
  try {
    await open();
  } catch (error) {
    meter.stop();
    throw error;
  }
  const offChoice = useAudioDeviceChoice.subscribe((now, before) => { if (now.mic !== before.mic) swapIf(() => chosenMic() !== openedFor); });
  const offDevices = onAudioDevicesChange(() => swapIf(async () => {
    const picked = chosenMic();
    if (!picked || stream?.getAudioTracks()[0]?.getSettings().deviceId === picked.id) return false;
    return (await listAudioDevices()).mics.some((d) => d.id === picked.id);
  }));

  return {
    node,
    get stream() { return stream!; },
    level: () => meter.level(),
    stop() {
      stopped = true;
      meter.stop();
      offChoice();
      offDevices();
      release(stream);
      try { source?.disconnect(); } catch { /* already detached */ }
    },
  };
}

function release(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => { try { t.stop(); } catch { /* already stopped */ } });
}
