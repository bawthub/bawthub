/**
 * TASK-3046: the call's menu, opened from the time in the composer's call
 * capsule. Every call setting is a named row showing its current value.
 * Anchored to the time button, above it, flipping below when there's no room.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Check, ChevronRight } from "lucide-react";
import { ViewportOverlay } from "@/lib/ui/ViewportOverlay";
import { CALL_LAYER_Z } from "./CallLayer";
import { canPopOutCall, popOutCall } from "./callPopout";
import { saveRoutePref, selectCallRoute, useCallRoute, type RoutePref } from "../nativeShell/callRoute";
import { moveToPhoneCall, usePlaysAsMedia } from "../nativeShell/phoneCallMode";
import { Switch } from "@/lib/ui/Switch";
import { CallSettingRows, SettingRow } from "./callSettings";
import ChatVoiceSection from "./voice/ChatVoiceSection";
import { inNativeShell } from "@/lib/nativeShell";
import type { VoiceCallControls } from "../voiceCallControls";
import type { AudioDeviceView, DeviceKind } from "../audioDeviceView";
import { CallDeviceChooser, CallDeviceRows, CallDevicesElsewhere } from "./CallDevices";

const MENU_W = 300;
const GAP = 8;
const VALUE = "shrink-0 text-caption text-cyan-200";

function ActionRow({ label, value, onClick, testId }: { label: string; value: ReactNode; onClick: () => void; testId?: string }) {
  return (
    <button type="button" onClick={onClick} data-testid={testId}
      className="flex min-h-11 w-full items-center gap-3 border-t border-white/5 px-4 text-left first:border-t-0 hover:bg-white/5">
      <span className="min-w-0 flex-1 truncate text-label text-white/90">{label}</span>
      <span className={`${VALUE} flex items-center gap-0.5`}>{value}<ChevronRight aria-hidden="true" className="h-3.5 w-3.5" /></span>
    </button>
  );
}

/**
 * Every output the phone offers, the current one ticked: pick any, earpiece included with a headset connected.
 * A hands-free call has none of its own; its earpiece and speaker make it a phone call (TASK-4142).
 */
function RoutePicker({ onClose }: { onClose: () => void }) {
  const current = useCallRoute((s) => s.current);
  const available = useCallRoute((s) => s.available);
  const asMedia = usePlaysAsMedia();
  const move = (route: RoutePref) => () => { onClose(); void moveToPhoneCall(route); };
  const rows = asMedia
    ? [
        { id: "media", label: "Hands-free", detail: "Speaker, earbuds or car", on: true, pick: () => {} },
        { id: "earpiece", label: "Earpiece", detail: null, on: false, pick: move("earpiece") },
        { id: "speaker", label: "Phone speaker", detail: null, on: false, pick: move("speaker") },
      ]
    : available.map((r) => ({
        id: r.id,
        label: r.type === "speaker" ? "Phone speaker" : r.name,
        detail: null,
        on: r.id === current?.id,
        pick: () => { saveRoutePref(r.type === "speaker" ? "speaker" : "earpiece"); selectCallRoute(r, "button"); },
      }));
  if (rows.length === 0) return null;
  return (
    <div role="radiogroup" aria-label="Sound plays on" data-testid="call-menu-route" className="border-b border-white/5 pb-1">
      <div className="px-4 pt-2 text-caption text-white/60">Sound plays on</div>
      {rows.map((r) => (
        <button key={r.id} type="button" role="radio" aria-checked={r.on} onClick={() => { if (!r.on) r.pick(); }}
          className="flex min-h-11 w-full items-center gap-3 px-4 text-left hover:bg-white/5">
          <span className="min-w-0 flex-1 truncate text-label text-white/90">
            {r.label}
            {r.detail && <span className="block truncate text-caption text-white/60">{r.detail}</span>}
          </span>
          {r.on && <Check aria-hidden="true" className="h-4 w-4 text-cyan-200" />}
        </button>
      ))}
      {asMedia && <div className="px-4 pb-1 pt-0.5 text-caption text-white/60">Earpiece and Phone speaker switch to a phone call.</div>}
    </div>
  );
}

/** Tab and Shift+Tab stay inside the open menu. */
function trapTab(e: ReactKeyboardEvent<HTMLElement>) {
  if (e.key !== "Tab") return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]), select:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])")];
  if (items.length === 0) return;
  const first = items[0], last = items[items.length - 1];
  const at = e.currentTarget.ownerDocument.activeElement;
  if (e.shiftKey ? at === first || !e.currentTarget.contains(at) : at === last) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
}

export function CallMenu({ controls, devices, anchor, onClose }: { controls: VoiceCallControls; /** Null while another window runs the call. */ devices: AudioDeviceView | null; anchor: HTMLElement; onClose: () => void }) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [choosing, setChoosing] = useState<DeviceKind | null>(null);
  const chosenRef = useRef<DeviceKind | null>(null);
  const showDevices = (kind: DeviceKind | null) => { chosenRef.current = kind ?? choosing; setChoosing(kind); };
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const bot = controls.callBot;
  const voiceName = controls.voices.find((v) => v.id === controls.voiceId)?.name ?? "Default";

  // Focus moves into the menu, so typing and Tab no longer reach the composer behind it.
  // Waits for the first placement: a menu still hidden while it's measured can't take focus.
  const placed = !!place;
  useEffect(() => {
    if (placed) menuRef.current?.querySelector<HTMLElement>("button, select, input")?.focus({ preventScroll: true });
  }, [placed, voiceOpen]);
  // Back from a device list: focus the row it came from. The list focuses itself.
  useEffect(() => {
    if (menuRef.current) menuRef.current.scrollTop = 0;
    if (!choosing && chosenRef.current) menuRef.current?.querySelector<HTMLElement>(`[data-device="${chosenRef.current}"]`)?.focus({ preventScroll: true });
  }, [choosing]);

  useLayoutEffect(() => {
    // The window that owns the time button: the page, or the Document PiP pop-out.
    const win = anchor.ownerDocument.defaultView ?? window;
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const h = menuRef.current?.offsetHeight ?? 0;
      const vw = win.innerWidth, vh = win.innerHeight;
      // Right edge on the time button's right edge, spanning left; flips below without room.
      const left = Math.max(GAP, Math.min(a.right - MENU_W, vw - MENU_W - GAP));
      // Above: pinned by its bottom edge, so rows that load late grow it upwards, never over the button.
      setPlace(a.top - GAP - h >= GAP || a.top > vh / 2 ? { left, bottom: vh - a.top + GAP, maxHeight: a.top - GAP * 2 } : { left, top: a.bottom + GAP, maxHeight: vh - a.bottom - GAP * 2 });
    };
    place();
    // A window resize, the phone keyboard or a split-pane drag moves the button.
    const vv = win.visualViewport;
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    ro?.observe(anchor);
    win.addEventListener("resize", place);
    vv?.addEventListener("resize", place);
    return () => { ro?.disconnect(); win.removeEventListener("resize", place); vv?.removeEventListener("resize", place); };
  }, [anchor]);

  // Same document as the menu: in the pop-out window the picker opens there too (TASK-3047).
  if (voiceOpen && bot) return <ChatVoiceSection selectedBot={bot} onClose={() => setVoiceOpen(false)} ownerDocument={anchor.ownerDocument} />;
  // ViewportOverlay owns Escape (topmost overlay only), the backdrop click and focus return to the trigger.
  return (
    // Opens in the trigger's own document, so in the pop-out window it shows there (TASK-3047).
    // A transparent click-catcher: it doesn't count as covering the composer under it.
    <ViewportOverlay onClose={onClose} ownerDocument={anchor.ownerDocument} covers={false} className={`fixed inset-0 ${CALL_LAYER_Z}`}>
      <div
        ref={menuRef}
        role="dialog"
        aria-modal="true"
        aria-label="Call options"
        data-testid="call-menu"
        tabIndex={-1}
        onKeyDown={trapTab}
        style={{ width: MENU_W, maxWidth: `calc(100vw - ${GAP * 2}px)`, left: place?.left ?? 0, top: place?.top, bottom: place?.bottom, maxHeight: place?.maxHeight, visibility: place ? "visible" : "hidden" }}
        className="fixed overflow-y-auto rounded-[14px] border border-cyan-200/20 bg-gradient-to-b from-[#0a192c] to-[#040c1b] py-1 text-white/90 shadow-[0_12px_32px_#000a]"
      >
        {choosing && devices ? <CallDeviceChooser kind={choosing} view={devices[choosing]} onBack={() => showDevices(null)} /> : <>
        {/* The phone app's sound belongs to Android: its own outputs, no device lists. */}
        {inNativeShell() ? <RoutePicker onClose={onClose} /> : !devices ? <CallDevicesElsewhere /> : <CallDeviceRows view={devices} muted={controls.isMuted} level={controls.micLevel} onChoose={showDevices} />}
        <SettingRow label="Pause auto-reply" hint={`${controls.botLabel} waits until you resume.`}>
          <Switch words className="text-cyan-200" label="Pause auto-reply" on={controls.isPaused} onChange={(v) => controls.setPaused(v)} />
        </SettingRow>
        {canPopOutCall() && (
          <ActionRow label="Pop out into its own window" value="" testId="call-menu-popout" onClick={() => { onClose(); void popOutCall(null); }} />
        )}
        {bot && <ActionRow label="Voice" value={<span className="max-w-[9rem] truncate">{voiceName}</span>} onClick={() => setVoiceOpen(true)} testId="call-menu-voice" />}
        <CallSettingRows controls={controls} />
        </>}
      </div>
    </ViewportOverlay>
  );
}
