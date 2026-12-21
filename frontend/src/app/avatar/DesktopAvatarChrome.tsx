"use client";

import { useEffect, useState } from "react";
import { ClipFeedbackHistory } from "../AvatarToolbar";
import { desktopChooseBot, desktopCommand, desktopOpenChat, desktopServers, desktopSetServer } from "./desktopMode";
import { saveMotionRecordingFromUi, SAVE_MOTION_HOTKEY } from "./useMotionRecorder";

/**
 * TASK-3300: the desktop avatar window's frame and title bar. Hidden until the
 * cursor reaches the model; the desktop app calls `window.__setHover(on)` as
 * the cursor arrives and leaves. Drag by the title, ⋯ for options, ✕ quits.
 */
export default function DesktopAvatarChrome<P extends { id: string; name: string }>({
  botName, activeBot, bots, presets, activePresetId, onPreset, models, modelPath, onModel, settingsOpen, onToggleSettings, chatOpen, onToggleChat, posing, onTogglePose, clipBarOn, onToggleClipBar, framings,
}: {
  /** Avatar models this bot can wear; picking one switches it, as in the full client. */
  models: ReadonlyArray<{ name: string; path: string }>;
  modelPath: string;
  onModel: (path: string) => void;
  botName: string;
  activeBot: string | null;
  bots: ReadonlyArray<{ slug: string; name: string }>;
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
}) {
  const [hover, setHover] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // A narrow window folds Chat/Pose/Settings into the ⋯ menu so the title
  // (the drag handle) keeps room.
  const [narrow, setNarrow] = useState(() => window.innerWidth < 380);
  useEffect(() => {
    const on = () => setNarrow(window.innerWidth < 380);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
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
    if (menuOpen) void desktopServers().then(setServers);
  }, [menuOpen]);

  const switchServer = (url: string) => {
    desktopSetServer(url).catch((e) => window.alert(String(e)));
  };
  const otherServer = () => {
    const url = window.prompt("BawtHub address", "");
    if (url) switchServer(url);
  };

  const fade ={ opacity: hover ? 1 : 0, transition: "opacity .15s" } as const;
  const btn = {
    width: 28, height: 24, border: 0, borderRadius: 6, background: "transparent",
    color: "inherit", cursor: "pointer",
  } as const;
  const toggle = (on: boolean) => ({
    ...btn, width: "auto", padding: "0 6px", whiteSpace: "nowrap" as const,
    background: on ? "rgba(138,124,255,.35)" : "transparent",
  });
  const item = { padding: "6px 10px", cursor: "pointer", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const;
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
        className="text-caption"
        style={{
          ...fade, position: "fixed", top: 0, left: 0, right: 0, height: 32, zIndex: 51,
          display: "flex", alignItems: "center", gap: 4, padding: "0 4px 0 10px",
          background: "rgba(16,20,48,.92)", borderRadius: "10px 10px 0 0",
          color: "#dfe3ff", userSelect: "none",
          pointerEvents: hover ? "auto" : "none",
        }}
      >
        <span
          style={{ flex: 1, cursor: "move", lineHeight: "32px", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}
          onMouseDown={(e) => { if (e.button === 0) desktopCommand("start_drag"); }}
        >
          {botName}
        </span>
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
        <button type="button" title="Options" aria-label="Options" style={btn} onClick={() => setMenuOpen((o) => !o)}>⋯</button>
        <button type="button" title="Close" aria-label="Close" style={btn} onClick={() => desktopCommand("quit")}>✕</button>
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
          role="menu"
          className="text-caption"
          style={{
            position: "fixed", top: 34, right: 36, zIndex: 52, minWidth: 160, padding: 4,
            maxHeight: "calc(100vh - 42px)", overflowY: "auto", overscrollBehavior: "contain",
            background: "rgba(16,20,48,.97)", border: "1px solid rgba(138,124,255,.4)", borderRadius: 8,
            color: "#dfe3ff",
          }}
        >
          {narrow && (<>
            <div role="menuitemcheckbox" aria-checked={chatOpen} style={item} onClick={() => { setMenuOpen(false); onToggleChat(); }}>{chatOpen ? "✓ " : "\u00a0\u00a0\u00a0"}💬 Chat</div>
            {onTogglePose && <div role="menuitemcheckbox" aria-checked={posing} style={item} onClick={() => { setMenuOpen(false); onTogglePose(); }}>{posing ? "✓ " : "\u00a0\u00a0\u00a0"}🦴 Pose</div>}
            <div role="menuitemcheckbox" aria-checked={settingsOpen} style={item} onClick={() => { setMenuOpen(false); onToggleSettings(); }}>{settingsOpen ? "✓ " : "\u00a0\u00a0\u00a0"}⚙ Settings</div>
            <div role="menuitemcheckbox" aria-checked={feedbackOpen} style={item} onClick={() => { setMenuOpen(false); setFeedbackOpen((o) => !o); }}>{feedbackOpen ? "✓ " : "\u00a0\u00a0\u00a0"}📝 Feedback</div>
            {divider}
          </>)}
          <div role="menuitemcheckbox" aria-checked={clipBarOn} style={item} onClick={() => { setMenuOpen(false); onToggleClipBar(); }}>{clipBarOn ? "✓ " : "\u00a0\u00a0\u00a0"}🎞 Clip bar</div>
          <div role="menuitem" style={item} title={`Save every joint's motion for the last 10 s as feedback for bots (${SAVE_MOTION_HOTKEY})`} onClick={() => { setMenuOpen(false); saveMotionRecordingFromUi(); }}>{"\u00a0\u00a0\u00a0"}⏺ Save last 10 s</div>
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
          <div style={{ height: 1, margin: "4px 0", background: "rgba(138,124,255,.25)" }} />
          <div style={{ padding: "6px 10px 2px", opacity: 0.55 }}>Bot</div>
          <div>
            {bots.map((b) => {
              const current = b.slug === activeBot;
              return (
                <div
                  key={b.slug}
                  role="menuitemradio"
                  aria-checked={current}
                  style={{ padding: "6px 10px", cursor: current ? "default" : "pointer", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  onClick={() => { if (!current) desktopChooseBot(b.slug); }}
                >
                  {current ? "✓ " : "\u00a0\u00a0\u00a0"}{b.name}
                </div>
              );
            })}
          </div>
          <div style={{ height: 1, margin: "4px 0", background: "rgba(138,124,255,.25)" }} />
          <div style={{ padding: "6px 10px 2px", opacity: 0.55 }}>Avatar</div>
          <div>
            {models.map((m) => {
              const current = m.path === modelPath;
              return (
                <div
                  key={m.path}
                  role="menuitemradio"
                  aria-checked={current}
                  style={{ padding: "6px 10px", cursor: current ? "default" : "pointer", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  onClick={() => { if (!current) onModel(m.path); }}
                >
                  {current ? "✓ " : "\u00a0\u00a0\u00a0"}{m.name}
                </div>
              );
            })}
          </div>
          {presets.length > 0 && (<>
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
          <div style={{ height: 1, margin: "4px 0", background: "rgba(138,124,255,.25)" }} />
          <div style={{ padding: "6px 10px", opacity: 0.45 }}>Mute voice (coming)</div>
          <div role="menuitem" style={{ padding: "6px 10px", cursor: "pointer" }} onClick={() => desktopCommand("quit")}>
            Close avatar
          </div>
        </div>
      )}
    </>
  );
}
