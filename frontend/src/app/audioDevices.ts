"use client";

/**
 * TASK-3798: the microphone and speaker the user picked for this browser.
 *
 * One choice for calls, dictation and everything a bot says aloud; null means
 * the system's own device. A picked device that isn't connected is skipped for
 * the system's device and used again when it returns, so the choice stays saved.
 */
import { useEffect, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { inNativeShell } from "./nativeShell/nativeShell";
import { DEVICE_STORE_KEYS } from "@/lib/prefKeys";

export interface AudioDevice {
  id: string;
  label: string;
}

interface AudioDeviceChoice {
  mic: AudioDevice | null;
  speaker: AudioDevice | null;
  setMic: (mic: AudioDevice | null) => void;
  setSpeaker: (speaker: AudioDevice | null) => void;
}

export const useAudioDeviceChoice = create<AudioDeviceChoice>()(
  persist(
    (set) => ({
      mic: null,
      speaker: null,
      setMic: (mic) => set({ mic }),
      setSpeaker: (speaker) => set({ speaker }),
    }),
    { name: DEVICE_STORE_KEYS.audioDevices, version: 1 },
  ),
);

/** The phone app's call route belongs to Android, so nothing is picked there. */
export const canChooseMic = (): boolean => !inNativeShell();

/** Calls play through an AudioContext and replies through a media element; both must be steerable. */
export function canChooseSpeaker(): boolean {
  return !inNativeShell()
    && typeof AudioContext !== "undefined" && "setSinkId" in AudioContext.prototype
    && typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;
}

export const chosenMic = (): AudioDevice | null => (canChooseMic() ? useAudioDeviceChoice.getState().mic : null);

/** Chromium also lists its aliases for the system's own devices; "System default" covers those. */
const SYSTEM_ALIASES = new Set(["", "default", "communications"]);

export interface AudioDeviceList {
  mics: AudioDevice[];
  speakers: AudioDevice[];
  /** Names of the system's own devices, where the browser tells. */
  systemMic: string | null;
  systemSpeaker: string | null;
}

const NO_DEVICES: AudioDeviceList = { mics: [], speakers: [], systemMic: null, systemSpeaker: null };

/** The device's own name: Chromium's aliases put "Default - " (translated) before it. */
export const deviceName = (label: string, devices: AudioDevice[]): string =>
  devices.find((d) => d.label && label.endsWith(d.label))?.label ?? label;

export async function listAudioDevices(): Promise<AudioDeviceList> {
  const devices = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? [];
  const of = (kind: MediaDeviceKind) => devices
    .filter((d) => d.kind === kind && !SYSTEM_ALIASES.has(d.deviceId))
    .map((d) => ({ id: d.deviceId, label: d.label }));
  const system = (kind: MediaDeviceKind, aliases: string[]) => {
    const label = aliases.map((id) => devices.find((d) => d.kind === kind && d.deviceId === id)?.label).find(Boolean);
    return label ? deviceName(label, of(kind)) : null;
  };
  return {
    mics: of("audioinput"),
    speakers: of("audiooutput"),
    // The order openMicStream asks in; sound with no pick plays on the plain default.
    systemMic: system("audioinput", ["communications", "default"]),
    systemSpeaker: system("audiooutput", ["default"]),
  };
}

/** Run `listener` whenever an audio device is connected or removed. */
export function onAudioDevicesChange(listener: () => void): () => void {
  const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  media?.addEventListener?.("devicechange", listener);
  return () => media?.removeEventListener?.("devicechange", listener);
}

/**
 * Connected devices for a picker. Empty until the browser has allowed the mic,
 * which fires no event: pass the open mic's name to read the list again then.
 */
export function useAudioDeviceList(openMic: string | null): AudioDeviceList {
  const [list, setList] = useState(NO_DEVICES);
  useEffect(() => {
    let live = true;
    const read = () => void listAudioDevices().then((next) => { if (live) setList(next); });
    read();
    const off = onAudioDevicesChange(read);
    return () => { live = false; off(); };
  }, [openMic]);
  return list;
}

/** An AudioContext or media element; TypeScript's DOM types lack the former's setSinkId. */
type SpeakerOutput = { sinkId?: unknown; setSinkId?: (id: string) => Promise<void> };

/**
 * Play `target` through the picked speaker, now and as the choice or the
 * connected devices change. Returns the cleanup.
 */
export function followSpeaker(target: AudioContext | HTMLMediaElement): () => void {
  const output = target as SpeakerOutput;
  if (!canChooseSpeaker() || !output.setSinkId) return () => {};
  let stopped = false;
  let last: Promise<void> = Promise.resolve();
  const apply = async () => {
    const { speaker } = useAudioDeviceChoice.getState();
    const connected = speaker && (await listAudioDevices()).speakers.some((d) => d.id === speaker.id);
    const id = connected ? speaker.id : "";
    if (stopped || id === (output.sinkId ?? "")) return;
    // A device that vanished meanwhile: the next devicechange settles it.
    await output.setSinkId!(id).catch((error: unknown) => console.warn("[audio] speaker not applied", error));
  };
  // One at a time, so a quick second pick can't finish before the first.
  const update = () => { last = last.then(apply); };
  update();
  const offChoice = useAudioDeviceChoice.subscribe((now, before) => { if (now.speaker !== before.speaker) update(); });
  const offDevices = onAudioDevicesChange(update);
  return () => { stopped = true; offChoice(); offDevices(); };
}

/** The speaker a call is using, for the call-audio log. */
export function speakerName(sinkId: unknown): string {
  const { speaker } = useAudioDeviceChoice.getState();
  if (!speaker) return "System default";
  return sinkId === speaker.id ? speaker.label : `System default (${speaker.label} not in use)`;
}
