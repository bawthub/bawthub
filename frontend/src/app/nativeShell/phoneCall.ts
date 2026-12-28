/**
 * TASK-4506: the iPhone app's phone call is placed before the call opens its mic.
 * Placing it, or moving it to another speaker, restarts the app's audio: done with
 * the mic already open, that lost the caller's first words. The mic is asked for right
 * behind it, without waiting for iOS; the app opens it with the call's audio (TASK-4537).
 *
 * NativeShellBridge places the call; other apps and browsers have nothing to do here.
 */
import { shellCall } from "@/lib/nativeShell";
import { notify } from "@/lib/notifications/notify";

export interface PlacedCall {
  /** Settles once the phone call is on, or can't be had. Fails when the app never says. */
  on: Promise<unknown>;
}

export interface PhoneCallPlacer {
  /** Settles once the mic may be asked for. `onHangUp`: the phone call was ended before the call here was on. */
  place: (onHangUp: () => void) => Promise<PlacedCall>;
  /** The call here didn't start after all. Does nothing once it is on. */
  drop: () => void;
}

let placer: PhoneCallPlacer | null = null;

/** iOS takes a second or so to end the last call and place this one, and gives up after 3 s itself. */
const PLACE_MS = 10_000;

/** The app's answer, or a failure the caller sees: an app that iOS stopped never answers (TASK-4536). */
export async function appAnswer<T>(answer: Promise<T>, withinMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The app stopped responding. Close BawtHub, open it again and call")), withinMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The app does this in well under a second. */
const STOP_MS = 5_000;

/** Tells the app to stop part of a call, again if it couldn't, and says `trouble` when that fails too (TASK-4539). Settles with the app's answer. */
export function stopInApp(method: "endCall" | "callMicStop", trouble: string): Promise<void> {
  const answer = shellCall(method).catch(() => shellCall(method)).then(() => undefined);
  void appAnswer(answer, STOP_MS).catch(() => notify.error(trouble, { durationMs: 30_000, source: "voice", dedupeKey: "stop-in-app" }));
  return answer.catch(() => undefined);
}

/** Returns its disconnect. */
export function setPhoneCallPlacer(next: PhoneCallPlacer): () => void {
  placer = next;
  return () => { if (placer === next) placer = null; };
}

export async function placePhoneCall(onHangUp: () => void): Promise<PlacedCall> {
  if (!placer) return { on: Promise.resolve() };
  const { on } = await appAnswer(placer.place(onHangUp), PLACE_MS);
  return { on: appAnswer(on, PLACE_MS) };
}

export function dropPhoneCall(): void {
  placer?.drop();
}
