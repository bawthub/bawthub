/**
 * TASK-3798: what the microphone and speaker picker shows, and its picks.
 *
 * The picker reads and writes only through here. Picks belong to this window: a
 * call another window runs uses that window's, so there is nothing to show here.
 */
import { type AudioDevice, type AudioDeviceList, canChooseMic, canChooseSpeaker, deviceName, useAudioDeviceChoice, useAudioDeviceList } from "./audioDevices";
import { type MicSignal, useOpenMic } from "./micSignal";
import { useVoiceCallControls } from "./voiceCallControls";

export type DeviceKind = "mic" | "speaker";

export interface DeviceView {
  devices: AudioDevice[];
  /** The device in use, or the one a call would use; null when the browser won't say. */
  name: string | null;
  /** In use because it is the system's, not because it was picked. */
  onSystem: boolean;
  systemName: string | null;
  picked: AudioDevice | null;
  /** The picked device isn't connected, so the system's is used. */
  disconnected: boolean;
  canChoose: boolean;
}

export interface AudioDeviceView {
  mic: DeviceView;
  speaker: DeviceView;
  signal: MicSignal;
}

function deviceView(devices: AudioDevice[], systemName: string | null, picked: AudioDevice | null, canChoose: boolean, open: string | null): DeviceView {
  // An empty list means the browser hasn't named any device yet, not that the pick is gone.
  const disconnected = !!picked && devices.length > 0 && !devices.some((d) => d.id === picked.id);
  const usesPick = !!picked && canChoose && !disconnected;
  // Just unplugged: the call still holds the dead mic until the system's has opened.
  const openName = open && !(disconnected && open.endsWith(picked.label)) ? deviceName(open, devices) : null;
  return {
    devices,
    name: openName ?? (usesPick ? picked.label : systemName),
    // The open mic is the truth: a pick that failed to open isn't in use.
    onSystem: !usesPick || (openName !== null && openName !== picked.label),
    systemName,
    picked,
    disconnected: disconnected && canChoose,
    canChoose,
  };
}

export function audioDeviceView(
  list: AudioDeviceList,
  choice: { mic: AudioDevice | null; speaker: AudioDevice | null },
  open: { label: string | null; signal: MicSignal },
  can: { mic: boolean; speaker: boolean },
): AudioDeviceView {
  return {
    mic: deviceView(list.mics, list.systemMic, choice.mic, can.mic, open.label),
    speaker: deviceView(list.speakers, list.systemSpeaker, choice.speaker, can.speaker, null),
    signal: open.signal,
  };
}

export function useAudioDeviceView(): AudioDeviceView {
  const open = useOpenMic();
  const choice = useAudioDeviceChoice();
  return audioDeviceView(useAudioDeviceList(open.label), choice, open, { mic: canChooseMic(), speaker: canChooseSpeaker() });
}

/** The live call's devices; null while another window runs it, since this window's aren't in use. */
export function useCallDeviceView(): AudioDeviceView | null {
  const view = useAudioDeviceView();
  return useVoiceCallControls((s) => s.remoteControls !== null) ? null : view;
}

/** The live call's mic, in this window and not muted, delivers no sound: a send keyword can't be heard. */
export function useNoMicSignal(): boolean {
  const silent = useOpenMic((s) => s.signal === "silent");
  return useVoiceCallControls((s) => silent && s.remoteControls === null && !!s.controls?.inCall && !s.controls.isMuted);
}

/** Pick a device, or null for the system's. */
export function pickAudioDevice(kind: DeviceKind, device: AudioDevice | null): void {
  const { setMic, setSpeaker } = useAudioDeviceChoice.getState();
  (kind === "mic" ? setMic : setSpeaker)(device);
}
