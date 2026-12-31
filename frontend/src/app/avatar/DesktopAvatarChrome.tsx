"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BotSelect } from "@/lib/bots/BotSelect";
import { Select, type SelectOption } from "@/lib/ui/Select";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import type { BotRecord } from "@/lib/useBots";
import { ClipFeedbackHistory } from "../AvatarToolbar";
import { desktopCommand, desktopOpenChat, desktopServers, desktopSetServer, useAvatarHidden } from "@/lib/desktopMode";
import { computerReady, openComputerSwitch, type ComputerReady } from "./computerUse";
import { pickOverlayBot } from "./overlayBotPick";
import type { BotAvatar } from "./useBotAvatar";
import { isMac } from "../spotlight/SpotlightContext";
import { saveMotionRecordingFromUi, SAVE_MOTION_HOTKEY } from "./useMotionRecorder";

/**
 * How the bar gives up space as the window narrows (it opens at 420px): the
 * drag space and the Avatar and Preset pickers shrink, then the pickers fold
 * into ⋯ together once they'd cut into the bot's name or DRAG_SPACE. Below
 * TIGHT_BELOW the buttons close up, the name shortens down to icon and arrow,
 * then the drag space shrinks further. Only then do the buttons fold into ⋯.
 */
const TIGHT_BELOW = 600;
const PICKER_MIN = 46;
const DRAG_SPACE = 60;
const DRAG_MIN = 36;
export const DESKTOP_BAR_HEIGHT = 32;

/** One of the bar's Avatar / Preset dropdowns: what it is, then the current choice. */
function BarPicker({ label, value, options, onChange }: {
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
}) {
  return (
    <Select
      size="sm"
      ariaLabel={`${label}: ${options.find((o) => o.value === value)?.label ?? "none"}`}
      className="min-w-[116px] shrink grow-0 basis-[184px]"
      triggerClassName="w-full rounded-[6px]focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
      value={value}
      options={options}
      onChange={onChange}
      renderTrigger={({ open, selectedOption }) => (
        <span
          title={`${label}: ${selectedOption?.label ?? "none"}`}
          className={`flex h-6 w-full items-center gap-1.5 rounded-[6px] px-[7px] text-caption ring-1 ring-inset transition-colors ${
            open ? "bg-[rgba(138,124,255,.35)] ring-[#b3aaff80]" : "bg-[rgba(138,124,255,.11)] ring-[#a098ea45] hover:bg-[rgba(138,124,255,.23)]"
          }`}
        >
          <span className="shrink-0 text-[#bcc2eb]">{label}</span>
          <span className="min-w-0 flex-1 truncate text-left font-medium text-white">{selectedOption?.label ?? "Choose…"}</span>
          <ChevronDown aria-hidden className={`h-3 w-3 shrink-0 opacity-85 transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      )}
    />
  );
}

/**
 * TASK-3300: the desktop avatar window's frame and title bar. Hidden until the
 * cursor reaches the model; the desktop app calls `window.__setHover(on)` as
 * the cursor arrives and leaves. The bot's name picks another bot, the empty
 * space beside it drags the window, ⋯ has options, ✕ hides it (older apps quit).
 */
export default function DesktopAvatarChrome<P extends { id: string; name: string }>({
  botName, activeBot, bots, presets, activePresetId, onPreset, models, modelPath, onModel, avatar, settingsOpen, onToggleSettings, chatOpen, onToggleChat, posing, onTogglePose, clipBarOn, onToggleClipBar, framings, app,
}: {
  /** Avatar models this bot can wear; picking one switches it, as in the full client. */
  models: ReadonlyArray<{ name: string; path: string }>;
  modelPath: string;
  onModel: (path: string) => void;
  /** TASK-4741: the bot's pinned avatar, the default, and pinning. */
  avatar: BotAvatar;
  botName: string;
  activeBot: string | null;
  bots: BotRecord[];
  /** The avatar's saved toggle presets; the menu lists them when there are any. */
  presets: ReadonlyArray<P>;
  activePresetId: string | null;
  onPreset: (preset: P) => void;
  /** TASK-3640: the avatar settings panel (the browser page's toolbar button). */
  settingsOpen: boolean;
  onToggleSettings: () => void;
  /** TASK-3640: the browser toolbar's other buttons, in the window. */
  chatOpen: boolean;
  onToggleChat: () => void;
  posing: boolean;
  /** Absent until a VRM model has loaded. */
  onTogglePose?: () => void;
  /** TASK-3653: the idle clip bar's on/off switch. */
  clipBarOn: boolean;
  onToggleClipBar: () => void;
  /** Close / Body / Full: the camera framings; empty while posing. */
  framings: ReadonlyArray<{ label: string; on: boolean; select?: () => void }>;
  /** TASK-3803: the desktop app's version and update check; absent in older apps. */
  app?: { version: string; auto: boolean; onAuto: (on: boolean) => void; /** Absent while a check or an install runs. */ onCheck?: () => void };
}) {
  const [hover, setHover] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const canHide = useAvatarHidden() !== null;
  /** TASK-3790: bot control of this computer; null in apps without it. */
  const [computer, setComputer] = useState<ComputerReady | null>(null);
  // The window widths below which the Avatar/Preset pickers, then the buttons,
  // fold into the ⋯ menu: what the bar needed when it last overflowed, measured
  // because names and buttons vary. They only count for the contents
  // (`fold.key`) they were measured with.
  const barRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => window.innerWidth);
  const [fold, setFold] = useState({ key: "", pickers: 0, buttons: 0 });
  const barKey = `${botName}|${!!onTogglePose}|${models.length > 0}|${presets.length > 0}`;
  const measured = fold.key === barKey;
  const pickersInBar = !(measured && width < fold.pickers);
  const narrow = !pickersInBar && width < fold.buttons;
  const tight = !pickersInBar && !narrow && width < TIGHT_BELOW;
  useEffect(() => {
    const on = () => setWidth(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar || narrow || bar.scrollWidth <= bar.clientWidth) return;
    const need = bar.scrollWidth;
    setFold((f) => pickersInBar ? { key: barKey, pickers: need, buttons: 0 } : { ...f, buttons: need });
  }, [pickersInBar, narrow, width, barKey, bots]);
  /** TASK-3639: the viewer's own clip feedback history. */
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  useEffect(() => {
    // Marks the page as the desktop window: hover-revealed bars follow the
    // app's hover flag, since :hover never clears once clicks pass through.
    document.documentElement.toggleAttribute("data-desktop-avatar", true);
    const w = window as unknown as { __setHover?: (on: boolean) => void };
    w.__setHover = (on) => {
      setHover(on);
      document.documentElement.toggleAttribute("data-desktop-hover", on);
      if (!on) { setMenuOpen(false); setFeedbackOpen(false); }
    };
    return () => {
      delete w.__setHover;
    };
  }, []);

  const [servers, setServers] = useState<string[]>([]);
  useEffect(() => {
    if (!menuOpen) return;
    void desktopServers().then(setServers);
    void computerReady().then(setComputer);
  }, [menuOpen]);

  // A press outside ⋯ and its menu, or Escape, closes the menu.
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onPress = (e: PointerEvent) => {
      const at = e.target as Node;
      if (!menuRef.current?.contains(at) && !menuButtonRef.current?.contains(at)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPress, true);
    return () => document.removeEventListener("pointerdown", onPress, true);
  }, [menuOpen]);
  useOverlayEscape(menuOpen, () => setMenuOpen(false));

  const switchServer = (url: string) => {
    desktopSetServer(url).catch((e) => window.alert(String(e)));
  };
  const otherServer = () => {
    const url = window.prompt("BawtHub address", "");
    if (url) switchServer(url);
  };

  const fade ={ opacity: hover ? 1 : 0, transition: "opacity .15s" } as const;
  const btn = {
    width: tight ? 22 : 28, height: 24, border: 0, borderRadius: 6, background: "transparent",
    color: "inherit", cursor: "pointer", flexShrink: 0,
  } as const;
  const toggle = (on: boolean) => ({
    ...btn, width: "auto", padding: tight ? "0 3px" : "0 6px", whiteSpace: "nowrap" as const,
    background: on ? "rgba(138,124,255,.35)" : "transparent",
  });
  const item = { padding: "6px 10px", cursor: "pointer", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const;
  /** An avatar's name, with whether it's this bot's own or everyone's default. */
  const labelled = ({ name, path }: { name: string; path: string }) =>
    path === avatar.pin ? `${name} · Pinned` : path === avatar.defaultPath ? `${name} · Default` : name;
  /** What picking one does, said before it's picked. */
  const pickEffect = avatar.pin ? `Just for now on ${botName}` : "Changes every unpinned bot";
  const nameOf = (path: string) => models.find((m) => m.path === path)?.name ?? "it";
  const divider = <div style={{ height: 1, margin: "4px 0", background: "rgba(138,124,255,.25)" }} />;

  return (
    <>
      <div
        aria-hidden
        style={{
          ...fade, position: "fixed", inset: "0 1px 1px 0", zIndex: 50, pointerEvents: "none",
          border: "1px solid rgba(138,124,255,.55)", borderRadius: 10, background: "rgba(12,16,40,.18)",
        }}
      />
      <div
        ref={barRef}
        className="text-caption"
        style={{
          ...fade, position: "fixed", top: 0, left: 0, right: 0, height: DESKTOP_BAR_HEIGHT, zIndex: 51,
          display: "flex", alignItems: "center", gap: tight ? 1 : 4, padding: "0 4px",
          background: "rgba(16,20,48,.92)", borderRadius: "10px 10px 0 0",
          color: "#dfe3ff", userSelect: "none",
          pointerEvents: hover ? "auto" : "none",
        }}
      >
        <div style={{ display: "flex", minWidth: PICKER_MIN, flexShrink: pickersInBar ? 0 : 1000 }}>
          {/* Remounted when the cursor leaves, so an open list closes with the bar. */}
          <BotSelect
            key={String(hover)}
            bots={bots}
            value={activeBot}
            onChange={(slug) => pickOverlayBot(slug)}
            placeholder={botName}
            ariaLabel={`Bot: ${botName}`}
            className="h-6 min-w-0 max-w-[180px] !border-transparent !bg-transparent !gap-0 !px-1 !py-0 hover:!bg-white/10"
            panelClassName="!max-h-[calc(100dvh-44px)] !bg-slate-950/95"
          />
        </div>
        <div
          data-desktop-drag=""
          style={{ flex: `1 1 ${DRAG_SPACE}px`, minWidth: pickersInBar ? DRAG_SPACE : DRAG_MIN, alignSelf: "stretch", cursor: "move" }}
          onMouseDown={(e) => { if (e.button === 0) desktopCommand("start_drag"); }}
        />
        {pickersInBar && (
          <div key={`pickers-${hover}`} style={{ display: "contents" }}>
            {models.length > 0 && (
              <BarPicker label="Avatar" value={modelPath}
                options={models.map((m) => ({ value: m.path, label: labelled(m), group: pickEffect, wrap: true }))}
                onChange={(path) => { if (path !== modelPath) onModel(path); }} />
            )}
            {presets.length > 0 && (
              <BarPicker label="Preset" value={activePresetId ?? ""}
                options={presets.map((p) => ({ value: p.id, label: p.name }))}
                onChange={(id) => { const p = presets.find((x) => x.id === id); if (p) onPreset(p); }} />
            )}
          </div>
        )}
        {!narrow && (<>
          <button type="button" title="Conversation" aria-pressed={chatOpen} style={toggle(chatOpen)} onClick={onToggleChat}>💬 Chat</button>
          {onTogglePose && (
            <button type="button" title={posing ? "Leave pose mode" : "Pose mode"} aria-pressed={posing} style={toggle(posing)} onClick={onTogglePose}>🦴 Pose</button>
          )}
          <button type="button" title="Avatar settings" aria-pressed={settingsOpen} style={toggle(settingsOpen)} onClick={onToggleSettings}>⚙ Settings</button>
          <button type="button" title="Your clip feedback" aria-label="Feedback" aria-pressed={feedbackOpen} style={toggle(feedbackOpen)} onClick={() => setFeedbackOpen((o) => !o)}>📝 Feedback</button>
        </>)}
        {activeBot ? (
          <button type="button" title="Open chat in browser" aria-label="Open chat in browser" style={btn} onClick={() => desktopOpenChat(activeBot)}>↗</button>
        ) : null}
        <button ref={menuButtonRef} type="button" title="Options" aria-label="Options" style={btn} onClick={() => setMenuOpen((o) => !o)}>⋯</button>
        <button type="button" title={canHide ? `Hide avatar. Its icon ${isMac() ? "in the menu bar" : "by the clock"} brings it back.` : "Close"}
          aria-label={canHide ? "Hide avatar" : "Close"} style={btn} onClick={() => desktopCommand(canHide ? "hide_avatar" : "quit")}>✕</button>
      </div>
      {/* Resize grip, bottom-right, shown with the frame. */}
      <div
        aria-label="Resize"
        title="Drag to resize"
        style={{
          ...fade, position: "fixed", right: 0, bottom: 0, width: 18, height: 18, zIndex: 51,
          cursor: "nwse-resize", pointerEvents: hover ? "auto" : "none",
          background: "linear-gradient(135deg, transparent 50%, rgba(138,124,255,.8) 50%)",
          borderRadius: "0 0 10px 0",
        }}
        onMouseDown={(e) => { if (e.button === 0) desktopCommand("start_resize"); }}
      />
      {hover && feedbackOpen && (
        <div data-clip-feedback-history="" role="dialog" aria-label="Your clip feedback"
          className="fixed right-2 z-[60] w-[min(22rem,calc(100vw-1rem))] max-h-[70vh] overflow-y-auto rounded-xl border border-white/10 bg-slate-950/95 p-2 shadow-xl"
          style={{ top: 40 }}>
          <ClipFeedbackHistory modelPath={modelPath} onDone={() => setFeedbackOpen(false)} />
        </div>
      )}
      {hover && menuOpen && (
        <div
          ref={menuRef}
          role="menu"
          // Choosing anything closes the menu; headings and greyed-out items don't.
          onClick={(e) => {
            if ((e.target as Element).closest('[role^="menuitem"]:not([aria-disabled="true"])')) setMenuOpen(false);
          }}
          className="text-caption"
          style={{
            position: "fixed", top: 34, right: 36, zIndex: 61, minWidth: 160, padding: 4,
            maxHeight: "calc(100vh - 42px)", overflowY: "auto", overscrollBehavior: "contain",
            background: "rgba(16,20,48,.97)", border: "1px solid rgba(138,124,255,.4)", borderRadius: 8,
            color: "#dfe3ff",
          }}
        >
          {narrow && (<>
            <div role="menuitemcheckbox" aria-checked={chatOpen} style={item} onClick={() => { onToggleChat(); }}>{chatOpen ? "✓ " : "\u00a0\u00a0\u00a0"}💬 Chat</div>
            {onTogglePose && <div role="menuitemcheckbox" aria-checked={posing} style={item} onClick={() => { onTogglePose(); }}>{posing ? "✓ " : "\u00a0\u00a0\u00a0"}🦴 Pose</div>}
            <div role="menuitemcheckbox" aria-checked={settingsOpen} style={item} onClick={() => { onToggleSettings(); }}>{settingsOpen ? "✓ " : "\u00a0\u00a0\u00a0"}⚙ Settings</div>
            <div role="menuitemcheckbox" aria-checked={feedbackOpen} style={item} onClick={() => { setFeedbackOpen((o) => !o); }}>{feedbackOpen ? "✓ " : "\u00a0\u00a0\u00a0"}📝 Feedback</div>
            {divider}
          </>)}
          <div role="menuitemcheckbox" aria-checked={clipBarOn} style={item} onClick={() => { onToggleClipBar(); }}>{clipBarOn ? "✓ " : "\u00a0\u00a0\u00a0"}🎞 Clip bar</div>
          <div role="menuitem" style={item} title={`Save every joint's motion for the last 10 s as feedback for bots (${SAVE_MOTION_HOTKEY})`} onClick={() => { saveMotionRecordingFromUi(); }}>{"\u00a0\u00a0\u00a0"}⏺ Save last 10 s</div>
          {divider}
          {framings.length > 0 && (<>
            <div style={{ padding: "6px 10px 2px", opacity: 0.55 }}>Framing</div>
            {framings.map((f) => (
              <div key={f.label} role="menuitemradio" aria-checked={f.on} aria-disabled={!f.select}
                style={{ ...item, opacity: f.select ? 1 : 0.4, cursor: f.select ? "pointer" : "default" }}
                onClick={() => f.select?.()}>
                {f.on ? "✓ " : "\u00a0\u00a0\u00a0"}{f.label}
              </div>
            ))}
            {divider}
          </>)}
          <div style={{ padding: "6px 10px 2px", opacity: 0.55 }}>Server</div>
          {[...new Set([window.location.origin, ...servers])].map((origin) => {
            const current = origin === window.location.origin;
            return (
              <div
                key={origin}
                role="menuitemradio"
                aria-checked={current}
                style={{ padding: "6px 10px", cursor: current ? "default" : "pointer", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                onClick={() => { if (!current) switchServer(origin); }}
              >
                {current ? "✓ " : "\u00a0\u00a0\u00a0"}{origin.replace(/^https:\/\//, "")}
              </div>
            );
          })}
          <div role="menuitem" style={{ padding: "6px 10px", cursor: "pointer" }} onClick={otherServer}>
            Other server…
          </div>
          {!pickersInBar && models.length > 0 && (<>
            {divider}
            <div style={{ padding: "6px 10px 2px", opacity: 0.55 }}>Avatar · {pickEffect}</div>
            <div>
              {models.map((m) => {
                const current = m.path === modelPath;
                return (
                  <div
                    key={m.path}
                    role="menuitemradio"
                    aria-checked={current}
                    style={{ ...item, cursor: current ? "default" : "pointer" }}
                    onClick={() => { if (!current) onModel(m.path); }}
                  >
                    {current ? "✓ " : "\u00a0\u00a0\u00a0"}{labelled(m)}
                  </div>
                );
              })}
            </div>
          </>)}
          {activeBot && models.length > 0 && (<>
            {pickersInBar && divider}
            {modelPath !== avatar.pin && <div role="menuitem" style={item} onClick={() => avatar.pinTo(modelPath)}>{"\u00a0\u00a0\u00a0"}📌 Pin {nameOf(modelPath)} to {botName}</div>}
            {avatar.pin && <div role="menuitem" style={item} onClick={avatar.unpin}>{"\u00a0\u00a0\u00a0"}Unpin · Use {nameOf(avatar.defaultPath)}</div>}
          </>)}
          {!pickersInBar && presets.length > 0 && (<>
            <div style={{ height: 1, margin: "4px 0", background: "rgba(138,124,255,.25)" }} />
            <div style={{ padding: "6px 10px 2px", opacity: 0.55 }}>Preset</div>
            <div>
              {presets.map((p) => {
                const current = p.id === activePresetId;
                return (
                  <div
                    key={p.id}
                    role="menuitemradio"
                    aria-checked={current}
                    style={{ padding: "6px 10px", cursor: "pointer", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                    onClick={() => onPreset(p)}
                  >
                    {current ? "✓ " : "\u00a0\u00a0\u00a0"}{p.name}
                  </div>
                );
              })}
            </div>
          </>)}
          {app && (<>
            {divider}
            <div style={{ padding: "6px 10px 2px", opacity: 0.55 }}>Version {app.version}</div>
            <div role="menuitemcheckbox" aria-checked={app.auto} style={item} onClick={() => app.onAuto(!app.auto)}>{app.auto ? "✓ " : "\u00a0\u00a0\u00a0"}Check on launch</div>
            <div role="menuitem" aria-disabled={!app.onCheck} style={{ ...item, opacity: app.onCheck ? 1 : 0.4, cursor: app.onCheck ? "pointer" : "default" }} onClick={app.onCheck}>{"\u00a0\u00a0\u00a0"}Check now</div>
          </>)}
          {computer && (<>
            {divider}
            <div role="menuitemcheckbox" aria-checked={computer.on} style={item} onClick={openComputerSwitch}>{computer.on ? "✓ " : "\u00a0\u00a0\u00a0"}Let bots use this computer…</div>
          </>)}
          <div style={{ height: 1, margin: "4px 0", background: "rgba(138,124,255,.25)" }} />
          <div style={{ padding: "6px 10px", opacity: 0.45 }}>Mute voice (coming)</div>
          {canHide && <div role="menuitem" style={item} onClick={() => desktopCommand("hide_avatar")}>Hide avatar</div>}
          <div role="menuitem" style={{ padding: "6px 10px", cursor: "pointer" }} onClick={() => desktopCommand("quit")}>
            {canHide ? "Quit" : "Close avatar"}
          </div>
        </div>
      )}
    </>
  );
}
