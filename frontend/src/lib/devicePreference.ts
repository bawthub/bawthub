import { useCallback, useState } from "react";
import type { DevicePrefKey } from "@/lib/prefKeys";

function deviceStorage(): Storage | undefined {
  return (typeof window === "undefined" ? globalThis : window).localStorage;
}

/** The saved text, or null when nothing is saved or this browser blocks storage. */
export function readDevicePreference(key: DevicePrefKey): string | null {
  try {
    return deviceStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Save text, or forget the setting with null. In a browser that blocks storage
 * the choice lasts until the page reloads. */
export function writeDevicePreference(key: DevicePrefKey, value: string | null): void {
  try {
    if (value === null) deviceStorage()?.removeItem(key);
    else deviceStorage()?.setItem(key, value);
  } catch {
    // Storage is full or blocked.
  }
}

/** How a setting turns into saved text and back. */
export interface DevicePreferenceFormat<T> {
  read: (raw: string | null) => T;
  write: (value: T) => string | null;
}

/** A switch saved as one of two words; anything else reads as `fallback`. */
export function switchFormat(on: string, off: string, fallback: boolean): DevicePreferenceFormat<boolean> {
  return {
    read: (raw) => (raw === on ? true : raw === off ? false : fallback),
    write: (value) => (value ? on : off),
  };
}

/** One of a fixed set of words; anything else reads as `fallback`. */
export function choiceFormat<T extends string>(choices: readonly T[], fallback: T): DevicePreferenceFormat<T> {
  return {
    read: (raw) => (choices.includes(raw as T) ? (raw as T) : fallback),
    write: (value) => value,
  };
}

/**
 * A setting kept in this browser (see prefKeys.ts for the ones kept on the
 * account). Define `format` outside the component so the setter stays stable.
 */
export function useDevicePreference<T>(
  key: DevicePrefKey,
  format: DevicePreferenceFormat<T>,
): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => format.read(readDevicePreference(key)));
  const save = useCallback((next: T) => {
    setValue(next);
    writeDevicePreference(key, format.write(next));
  }, [key, format]);
  return [value, save];
}
