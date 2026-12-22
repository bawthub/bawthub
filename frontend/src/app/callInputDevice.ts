/**
 * TASK-2947: which microphone a voice call asks for.
 *
 * On Android, Chrome routes a call's audio over Bluetooth hands-free (a car,
 * a headset) only when the page records from the Bluetooth input: selecting
 * that device is what makes Chrome open the Bluetooth call link, which then
 * carries the call's playback too. Recording from "default" keeps the phone's
 * own mic, and playback stays on the phone's speaker. So on Android a call
 * prefers a Bluetooth input when one is listed, like a phone call does.
 * Everywhere else it keeps the OS default (see micOpusRecorder.ts).
 *
 * TASK-2951: not in the BawtHub phone app. There Android Telecom owns the
 * call's route; asking Chromium for the Bluetooth input exactly makes it take
 * the route too, and the capture came back silent. The default input follows
 * whatever route Telecom picked (Bluetooth, speaker or earpiece).
 */
import { inNativeShell } from "./nativeShell/nativeShell";

// Only real Bluetooth inputs. Chrome on Android always lists the phone's own
// "Headset earpiece" input, before "Bluetooth headset"; picking it routes the
// call to the earpiece (seen on a Fold, TASK-2947).
const BLUETOOTH_LABEL = /bluetooth/i;

/**
 * The call records from an Android headset or car. Judged by the opened track,
 * so it also holds for a picked mic and after a refused Bluetooth request.
 */
export const isHeadsetInput = (
  label: string | undefined,
  userAgent: string = navigator.userAgent,
  nativeShell: boolean = inNativeShell(),
): boolean => !nativeShell && /Android/i.test(userAgent) && BLUETOOTH_LABEL.test(label ?? "");

export interface CallInputChoice {
  deviceId: string;
  /** Labels of the listed inputs, for the call-audio log. */
  inputs: string[];
}

export async function chooseCallInputDevice(
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
  mediaDevices: Pick<MediaDevices, "enumerateDevices"> | undefined =
    typeof navigator === "undefined" ? undefined : navigator.mediaDevices,
  nativeShell: boolean = inNativeShell(),
): Promise<CallInputChoice> {
  const fallback: CallInputChoice = { deviceId: "default", inputs: [] };
  if (!mediaDevices?.enumerateDevices) return fallback;
  try {
    const inputs = (await mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
    const labels = inputs.map((d) => d.label || "(unlabelled)");
    if (nativeShell || !/Android/i.test(userAgent)) return { deviceId: "default", inputs: labels };
    const bluetooth = inputs.find((d) => d.deviceId && d.deviceId !== "default" && BLUETOOTH_LABEL.test(d.label));
    return { deviceId: bluetooth?.deviceId ?? "default", inputs: labels };
  } catch {
    return fallback;
  }
}
