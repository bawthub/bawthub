import { useEffect, useState } from "react";
import { callStopNote } from "../callAudioDiagnostics";
import { callComposerKeepOnHangUp } from "../callComposer";
import { useVoiceCallControls } from "../voiceCallControls";
import { saveRoutePref, useCallRoute, type RoutePref } from "./callRoute";
import { savePhoneMic } from "./handsFree";
import { onShellEvent, shellInfo } from "@/lib/nativeShell";

/**
 * TASK-4142: a hands-free call on Android plays as media, so the phone offers
 * no outputs to pick. The speaker button then opens the picker, whose earpiece
 * and speaker move the call to a phone call, which has them.
 */
export function usePlaysAsMedia(): boolean {
  const handsFree = useVoiceCallControls((s) => s.handsFree);
  const noRoutes = useCallRoute((s) => s.available.length === 0);
  const [android, setAndroid] = useState(false);
  useEffect(() => {
    let live = true;
    void shellInfo().then((info) => { if (live) setAndroid(info?.platform === "android"); });
    return () => { live = false; };
  }, []);
  return android && handsFree && noRoutes;
}

/** The phone's call takes this long to end at most; then the new one starts anyway. */
const END_WAIT_MS = 1500;

/** Calls the same bot again as a phone call playing on `route`: same time, mute, pause and conversation. */
export async function moveToPhoneCall(route: RoutePref): Promise<void> {
  savePhoneMic(false);
  saveRoutePref(route);
  const { controls, movingCall, narrator } = useVoiceCallControls.getState();
  if (!controls?.inCall || movingCall) return;
  const { callBot, callDuration, isMuted, isPaused } = controls;
  // Android refuses a second call while the first one is still closing.
  const ended = new Promise<void>((resolve) => {
    const done = () => { off(); clearTimeout(timer); resolve(); };
    const off = onShellEvent<{ state?: string }>("callState", (d) => { if (d?.state === "ended") done(); });
    const timer = setTimeout(done, END_WAIT_MS);
  });
  callStopNote("to-phone-call", { route });
  callComposerKeepOnHangUp();
  useVoiceCallControls.setState({ movingCall: controls });
  controls.hangUp();
  await ended;
  const s = useVoiceCallControls.getState();
  // Its private conversation ended meanwhile, or something else already started a call.
  if (!s.movingCall || s.startRequested) return;
  if (s.controls?.inCall) return s.clearStartRequest();
  useVoiceCallControls.setState({ resume: { seconds: callDuration, muted: isMuted, paused: isPaused, narrator } });
  s.requestStart(callBot, "to-phone-call");
}
