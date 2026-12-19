"use client";

import { useEffect, useState } from "react";
import { desktopChooseBot, desktopCommand, desktopOpenChat, desktopServers, desktopSetServer } from "./desktopMode";

/**
 * TASK-3300: the desktop avatar window's frame and title bar. Hidden until the
 * cursor reaches the model; the desktop app calls `window.__setHover(on)` as
 * the cursor arrives and leaves. Drag by the title, ⋯ for options, ✕ quits.
 */
export default function DesktopAvatarChrome<P extends { id: string; name: string }>({
  botName, activeBot, bots, presets, activePresetId, onPreset, models, modelPath, onModel,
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
}) {
  const [hover, setHover] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const w = window as unknown as { __setHover?: (on: boolean) => void };
    w.__setHover = (on) => {
      setHover(on);
      document.documentElement.toggleAttribute("data-desktop-hover", on);
      if (!on) setMenuOpen(false);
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
