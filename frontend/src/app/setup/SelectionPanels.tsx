import type { ReactNode } from "react";
import type { SignInPosture, VoiceStatus } from "./api";

interface AccessPanelProps {
  /** undefined while loading; null when this server can't report it. */
  posture: SignInPosture | null | undefined;
  /** null while the voice backend is being checked. */
  voice: VoiceStatus | null;
}

export function voiceSummary(voice: VoiceStatus | null): string {
  if (!voice) return "checking";
  if (voice.mode === "off") return "off";
  if (voice.mode === "unknown") return "couldn't check";
  const pocketLabel = voice.moshi ? "on (Pocket and Moshi GPU voices)" : "on (Pocket voices)";
  const label = voice.mode === "pocket" ? pocketLabel : "on (your own voice server)";
  return voice.degraded ? `${label}, not healthy yet` : label;
}

export function signInSummary(posture: SignInPosture | null | undefined): string {
  if (posture === undefined) return "checking";
  if (posture === null) return "not reported by this version";
  if (posture.sessionMode === "off") return "off (trusted network)";
  if (posture.sessionMode === "enroll") return "being turned on";
  return "everyone signs in";
}

const VOICE_DETAIL: Record<VoiceStatus["mode"], string> = {
  pocket: "Bots can speak their replies. Their voices run on this computer's processor, so no GPU is needed.",
  external: "Speech runs on the voice server chosen when BawtHub was installed.",
  unknown: "The voice server didn't answer just now. It may be restarting; voice setup is left unchanged.",
  off: "BawtHub was installed without voice. To add it, run the install command again and choose Change settings.",
};

export function voiceDetail(voice: VoiceStatus): string {
  const detail = VOICE_DETAIL[voice.mode];
  if (voice.mode !== "pocket") return detail;
  return `${pocketDetail(voice)}${microphoneDetail(voice)}`;
}

function pocketDetail(voice: VoiceStatus): string {
  if (voice.moshi === "ready") return "Bots can speak their replies with Pocket on the CPU or Moshi voices on the GPU.";
  if (voice.moshi === "starting") return "Bots can speak their replies with Pocket now. Moshi GPU voices are still starting; the first start downloads their models.";
  return VOICE_DETAIL.pocket;
}

function microphoneDetail(voice: VoiceStatus): string {
  if (voice.microphone === true) return " You can talk to them too: speech recognition is on.";
  if (voice.microphone === false) return " Speech recognition isn't included, so you type to them.";
  return "";
}

function insecureRemote(origin: string | null): boolean {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1";
  } catch {
    return false;
  }
}

/** Lets long hostnames wrap after a dot, slash or colon instead of mid-label. */
function breakAtDots(value: string): ReactNode[] {
  return value.split(/(?<=[./:])/).flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]));
}

/** Read-only: the installer's Change settings owns sign-in and the address. */
export function AccessPanel({ posture, voice }: AccessPanelProps) {
  const rows: { label: string; value: string; wide?: boolean }[] = [{ label: "Sign-in", value: signInSummary(posture) }];
  if (posture && posture.sessionMode !== "off") {
    rows.push(
      { label: "Address", value: posture.signInOrigin ?? "not set", wide: true },
      { label: "Passkeys work on", value: posture.passkeyDomain ?? "not available", wide: true },
      // The server keeps password recovery even when ordinary password sign-in is off.
      { label: "Password sign-in", value: posture.passwordEnabled ? "on" : "off (kept for account recovery)" },
    );
  }
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <h3 className="text-title font-semibold text-white/85">How people reach this install</h3>
        <p className="max-w-2xl text-reading leading-7 text-white/60">
          These are the settings in effect now. You can rename a free BawtHub address later in Settings &gt; Updates, under Address. To change the sign-in mode or use your own domain, run the installer again and choose Change settings.
        </p>
      </div>
      <dl className="grid gap-3 text-body sm:grid-cols-2" aria-live="polite">
        {[...rows.filter((r) => !r.wide), ...rows.filter((r) => r.wide)].map((row) => (
          <div key={row.label} className={`min-w-0 rounded-lg ${row.wide ? "sm:col-span-2" : ""} border border-white/10 bg-white/[0.025] p-3`}>
            <dt className="text-white/45">{row.label}</dt>
            <dd className="mt-1 break-words font-medium text-white/80">{row.wide ? breakAtDots(row.value) : row.value}</dd>
          </div>
        ))}
      </dl>
      {posture && posture.sessionMode !== "off" && insecureRemote(posture.signInOrigin) && (
        <p className="max-w-2xl rounded-lg border border-amber-300/20 bg-amber-300/5 px-4 py-3 text-body leading-6 text-amber-100/85">
          {posture.passwordEnabled
            ? "Browsers allow passkeys only over HTTPS or on localhost, so at this address sign in with a password."
            : "Browsers allow passkeys only over HTTPS or on localhost, and password sign-in is off, so at this address only password account recovery works here. Sign in on this computer instead."}
        </p>
      )}
      {posture?.sessionMode === "off" && (
        <p className="max-w-2xl rounded-lg border border-amber-300/20 bg-amber-300/5 px-4 py-3 text-body leading-6 text-amber-100/85">
          Anyone who can reach this computer can use BawtHub as any user. Keep it on a network you trust.
        </p>
      )}
      <div className="rounded-xl border border-white/10 bg-white/[0.025] p-4" aria-live="polite">
        <span className="block font-medium text-white/80">Voice: {voiceSummary(voice)}</span>
        {voice && <span className="mt-1 block text-body leading-6 text-white/50">{voiceDetail(voice)}</span>}
      </div>
    </div>
  );
}
