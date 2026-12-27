/**
 * TASK-3798: the microphone and speaker rows of the call menu and the pre-call
 * view, and the list each one opens (mockup TASK-3799). The rows name the
 * device in use, not only the saved pick, and a meter shows whether the mic
 * delivers any sound.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Mic, Volume2 } from "lucide-react";
import { cancelCappedFrame, requestCappedFrame } from "@/lib/cappedFrame";
import { type AudioDeviceView, type DeviceKind, type DeviceView, pickAudioDevice } from "../audioDeviceView";
import type { AudioDevice } from "../audioDevices";
import { DESKTOP_AVATAR } from "@/lib/desktopMode";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import type { MicTest } from "./useMicTest";

const TITLE: Record<DeviceKind, string> = { mic: "Microphone", speaker: "Speaker" };
const ICON = { mic: Mic, speaker: Volume2 };
const BARS = 16;
const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-300/70";

/** Level bars, drawn on the shared 30 fps scheduler; writes only on change. */
function MicMeter({ level }: { level: () => number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let id = 0, shown = -1;
    const draw = () => {
      id = requestCappedFrame(draw);
      const lit = Math.round(Math.min(1, level() * 1.6) * BARS);
      if (lit === shown || !ref.current) return;
      shown = lit;
      ref.current.setAttribute("aria-valuenow", String(lit));
      [...ref.current.children].forEach((bar, i) => bar.toggleAttribute("data-lit", i < lit));
    };
    id = requestCappedFrame(draw);
    return () => cancelCappedFrame(id);
  }, [level]);
  return (
    <div ref={ref} role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={BARS} aria-valuenow={0} className="mb-1 flex h-2.5 items-center gap-[3px]">
      {Array.from({ length: BARS }, (_, i) => <i key={i} className="h-1.5 flex-1 rounded-sm bg-[#283e54] data-[lit]:bg-emerald-400" />)}
    </div>
  );
}

function DeviceRow({ kind, view, onOpen }: { kind: DeviceKind; view: DeviceView; onOpen: () => void }) {
  const Icon = ICON[kind];
  const body = (
    <>
      <Icon aria-hidden="true" className="mt-0.5 h-[17px] w-[17px] shrink-0 text-sky-200/80" />
      <span className="min-w-0 flex-1">
        <span className="block text-label font-semibold text-white/95">{TITLE[kind]}</span>
        <span className="block text-caption text-slate-300 [overflow-wrap:anywhere]">
          {view.onSystem && <span className="text-cyan-200">System default</span>}
          {!view.canChoose
            ? <> · Change it in your device’s sound settings.</>
            : view.name && <>{view.onSystem && " · "}{view.name}</>}
        </span>
      </span>
    </>
  );
  const className = `flex min-h-14 w-full items-start gap-2.5 px-4 py-2 text-left ${kind === "speaker" ? "border-t border-white/5" : ""}`;
  if (!view.canChoose) return <div className={className} data-testid={`call-device-${kind}`}>{body}</div>;
  return (
    <button type="button" onClick={onOpen} aria-haspopup="dialog" data-device={kind} data-testid={`call-device-${kind}`} className={`${className} ${FOCUS} hover:bg-white/5`}>
      {body}
      <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 self-center text-cyan-200" />
    </button>
  );
}

/** Which picked devices are missing, in one sentence; null when none is. */
export function disconnectedText({ mic, speaker }: Pick<AudioDeviceView, "mic" | "speaker">): string | null {
  if (mic.disconnected && speaker.disconnected) {
    return mic.picked!.label === speaker.picked!.label
      ? `${mic.picked!.label} disconnected. Both devices are using the system default.`
      : "Your microphone and speaker disconnected. Both are using the system default.";
  }
  if (mic.disconnected) return `${mic.picked!.label} disconnected. Your microphone is using the system default.`;
  if (speaker.disconnected) return `${speaker.picked!.label} disconnected. Your speaker is using the system default.`;
  return null;
}

export function CallDeviceRows({ view, muted = false, level, test, onChoose }: {
  view: AudioDeviceView;
  muted?: boolean;
  level: () => number;
  /** Before a call the mic is off until it is tested. */
  test?: MicTest;
  onChoose: (kind: DeviceKind) => void;
}) {
  const listening = !muted && (!test || test.on);
  const silent = view.signal === "silent";
  const [text, tone] = test?.error ? [test.error, "text-amber-200"]
    : muted ? ["Muted", "text-slate-300"]
    : !listening ? ["Mic off", "text-slate-300"]
    : silent ? ["No sound detected. Try another mic.", "text-amber-200"]
    : view.signal === "sound" ? ["Sound detected", "text-emerald-300"]
    : ["Listening for sound…", "text-slate-300"];
  const missing = disconnectedText(view);
  return (
    <div className="w-full text-left" data-testid="call-devices">
      <DeviceRow kind="mic" view={view.mic} onOpen={() => onChoose("mic")} />
      <div className="pb-2.5 pl-[43px] pr-4">
        {listening && <MicMeter level={level} />}
        <div role="status" data-testid="call-mic-signal" className={`text-caption ${tone}`}>{text}</div>
        {test && (
          <button type="button" onClick={test.toggle} data-testid="mic-test" className={`-ml-1 flex min-h-11 items-center rounded-lg px-1 text-label text-cyan-200 hover:text-cyan-100 ${FOCUS}`}>
            {test.on ? "Stop test" : "Test microphone"}
          </button>
        )}
      </div>
      <DeviceRow kind="speaker" view={view.speaker} onOpen={() => onChoose("speaker")} />
      {missing && <div role="status" className="mx-4 mb-2.5 mt-1 rounded-lg bg-amber-400/10 px-2.5 py-2 text-caption text-amber-200 [overflow-wrap:anywhere]">{missing}</div>}
    </div>
  );
}

/** Takes the rows' place while another window runs the call: a pick here wouldn't reach it. */
export function CallDevicesElsewhere() {
  return (
    <p data-testid="call-devices-elsewhere" className="px-4 py-3 text-left text-label text-slate-300">
      This call is using the {DESKTOP_AVATAR ? "browser" : "avatar window"}. Pick its mic and speaker there.
    </p>
  );
}

function Choice({ checked, disabled, onPick, children }: { checked: boolean; disabled?: boolean; onPick?: () => void; children: ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={checked} disabled={disabled} onClick={onPick}
      className={`flex min-h-12 w-full items-center gap-3 border-t border-white/5 px-4 py-2 text-left text-label text-white/90 hover:bg-white/5 disabled:cursor-default disabled:opacity-65 aria-checked:bg-cyan-600/15 aria-checked:text-cyan-200 ${FOCUS}`}>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</span>
      {checked && <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-cyan-200" />}
    </button>
  );
}

/** One device list. It takes the place of the rows; Escape and Back return to them. */
export function CallDeviceChooser({ kind, view, onBack }: { kind: DeviceKind; view: DeviceView; onBack: () => void }) {
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => backRef.current?.focus({ preventScroll: true }), []);
  useOverlayEscape(true, onBack, { within: backRef });
  const pick = (device: AudioDevice | null) => { pickAudioDevice(kind, device); onBack(); };
  const { devices, picked, disconnected } = view;
  return (
    <div className="w-full text-left" data-testid="call-device-list">
      <div className="sticky -top-1 z-[1] flex items-center gap-2 bg-[#0a192c] pr-4">
        <button ref={backRef} type="button" onClick={onBack} aria-label="Back to call options" className={`grid h-11 w-11 place-items-center rounded-lg text-cyan-200 ${FOCUS}`}>
          <ChevronLeft aria-hidden="true" className="h-4 w-4" />
        </button>
        <b className="text-label font-semibold text-white/95">{TITLE[kind]}</b>
        {devices.length > 0 && <small className="ml-auto text-caption text-slate-400">{devices.length === 1 ? "1 device" : `${devices.length} devices`}</small>}
      </div>
      <div role="radiogroup" aria-label={TITLE[kind]}>
        <Choice checked={!picked || disconnected} onPick={() => pick(null)}>
          <span className="block font-semibold">System default</span>
          {view.systemName && <span className="block text-caption text-slate-300">{view.systemName}</span>}
        </Choice>
        {devices.map((d) => (
          <Choice key={d.id} checked={picked?.id === d.id} onPick={() => pick(d)}>{d.label || "Unnamed device"}</Choice>
        ))}
        {disconnected && (
          <Choice checked={false} disabled>
            {picked!.label}<span className="block text-caption text-slate-300">Disconnected</span>
          </Choice>
        )}
      </div>
      {devices.length === 0 && (
        <p className="border-t border-white/5 px-4 py-3 text-caption text-slate-300">Your other devices show here once the browser allows the microphone.</p>
      )}
    </div>
  );
}
