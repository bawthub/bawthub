"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X, Maximize2, Settings2, Crosshair } from "lucide-react";
import { useAppStore } from "../../useAppStore";
import { useVoiceCall } from "../../VoiceCallContext";
import { notify } from "../../notifications/notify";
import {
  useAvatarPipStore,
  useAvatarVisibleForBot,
  PIP_SIZES,
  PIP_MARGIN,
  DEFAULT_TRANSFORM,
  type PipTransform,
} from "./useAvatarPipStore";
import Live2DCanvas, { type Live2DAvatarApi } from "./Live2DCanvas";
import { useAvatarModel } from "./useAvatarModel";
import PipErrorBoundary from "./PipErrorBoundary";

/**
 * Keep a window of size (w,h) inside the viewport (margin on each edge) but
 * otherwise leave it exactly where the user dropped it — no corner snapping, so
 * the PIP can sit anywhere, including dead center.
 */
// Minimum px of the window that must stay on-screen at any edge. The box is
// otherwise free to slide OFF-screen (so you can park the empty side of the box
// past the viewport and only the character shows) — we just keep a grabbable
// sliver reachable so it can never be lost entirely.
const EDGE_KEEP = 48;

function clampToViewport(
  x: number,
  y: number,
  w: number,
  h: number,
): { x: number; y: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  return {
    // Left edge may go to `EDGE_KEEP - w` (box mostly off the left, sliver of its
    // right edge showing); right edge to `vw - EDGE_KEEP` (mostly off the right).
    x: Math.min(Math.max(EDGE_KEEP - w, x), vw - EDGE_KEEP),
    y: Math.min(Math.max(EDGE_KEEP - h, y), vh - EDGE_KEEP),
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
/** Min/max free-form window dimensions (px). */
const MIN_W = 140, MIN_H = 180;

function isNarrow(): boolean {
  return typeof window !== "undefined" && window.innerWidth < 640;
}

/**
 * Default corner for first placement. Desktop: bottom-right. Mobile (narrow):
 * TOP-LEFT — the right edge holds the fixed bot rail and the bottom holds the
 * composer, so the top-left corner (just under the nav) is the only spot that
 * blocks neither.
 */
function defaultCorner(w: number, h: number): { x: number; y: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 400;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  if (isNarrow()) {
    return { x: PIP_MARGIN, y: PIP_MARGIN + 56 }; // top-left, clear of the top nav
  }
  return {
    x: Math.max(PIP_MARGIN, vw - w - PIP_MARGIN),
    y: Math.max(PIP_MARGIN, vh - h - PIP_MARGIN),
  };
}

export default function AvatarPip() {
  const size = useAvatarPipStore((s) => s.size);
  const customSize = useAvatarPipStore((s) => s.customSize);
  const pos = useAvatarPipStore((s) => s.pos);
  const moved = useAvatarPipStore((s) => s.moved);
  const transforms = useAvatarPipStore((s) => s.transforms);
  const setPos = useAvatarPipStore((s) => s.setPos);
  const cycle = useAvatarPipStore((s) => s.cycleSize);
  const setSize = useAvatarPipStore((s) => s.setSize);
  const setCustomSize = useAvatarPipStore((s) => s.setCustomSize);
  const setTransform = useAvatarPipStore((s) => s.setTransform);
  const setVisibleForBot = useAvatarPipStore((s) => s.setVisibleForBot);

  const selectedBot = useAppStore((s) => s.selectedBot);
  // Visibility is per-bot: this one app-shell PIP shows/hides by the currently
  // selected bot's saved flag.
  const visible = useAvatarVisibleForBot(selectedBot);
  const { outputAnalyserRef, audioOutput } = useVoiceCall();
  const queryClient = useQueryClient();

  // Live window size while resizing (px). Falls back to custom/preset size.
  const [liveSize, setLiveSize] = useState<{ w: number; h: number } | null>(null);
  const dims = liveSize ?? customSize ?? PIP_SIZES[size];

  // Live position while dragging (px, top-left). Falls back to persisted pos.
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  // Live character framing while pinching. Falls back to the stored per-model
  // transform (see effectiveTransform below).
  const [liveTransform, setLiveTransform] = useState<PipTransform | null>(null);
  const liveTransformRef = useRef<PipTransform | null>(null);
  useEffect(() => { liveTransformRef.current = liveTransform; }, [liveTransform]);
  const [showPicker, setShowPicker] = useState(false);
  const [failure, setFailure] = useState({ path: "" as string | null | undefined, failed: false });
  const frameRef = useRef<HTMLDivElement>(null);
  // The transparent gesture layer over the character. Its pointer-events toggle
  // between 'auto' (a press lands on the character → drag/pinch) and 'none'
  // (press over the box's transparent area falls through to the chat behind).
  const hitLayerRef = useRef<HTMLDivElement>(null);
  // The renderer's imperative API (per-pixel hitTest lives here).
  const apiRef = useRef<Live2DAvatarApi | null>(null);
  // Whether the gesture layer is currently interactive (true only during a
  // gesture; presses are gated per-pixel by the window pointerdown listener).
  const [hitInteractive, setHitInteractive] = useState(false);

  // --- gesture state (multitouch) ---
  // Active pointers on the frame; 1 = move window, 2 = pinch (zoom+pan model).
  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const moveState = useRef<{ active: boolean; dx: number; dy: number }>({ active: false, dx: 0, dy: 0 });
  const pinchState = useRef<{
    active: boolean;
    startDist: number;
    startMid: { x: number; y: number };
    start: PipTransform;
  }>({ active: false, startDist: 0, startMid: { x: 0, y: 0 }, start: DEFAULT_TRANSFORM });
  // Resize handle drag state (bottom-right corner).
  const resizeState = useRef<{ active: boolean; sx: number; sy: number; sw: number; sh: number }>(
    { active: false, sx: 0, sy: 0, sw: 0, sh: 0 },
  );
  // Desktop pan: Shift+drag pans the character (plain drag moves the window).
  const panDragState = useRef<{ active: boolean; sx: number; sy: number; start: PipTransform }>(
    { active: false, sx: 0, sy: 0, start: DEFAULT_TRANSFORM },
  );

  // --- data: models + per-bot assignments (shared hook) ---
  const { models, assignedPath, config: activeConfig } = useAvatarModel(selectedBot, visible);

  const assignMutation = useMutation({
    mutationFn: async (vars: { botSlug: string; modelPath: string }) => {
      const res = await fetch("/api/avatar/live2d-assignments", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(vars),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["live2d-assignments"] }),
    onError: (err) => notify.error(`Couldn't change the avatar model (${err instanceof Error ? err.message : "network error"})`),
  });

  // A path change resets the crash flag (including when switching back later).
  // React's guarded render-time state adjustment keeps the retry in the same commit.
  if (failure.path !== assignedPath) setFailure({ path: assignedPath, failed: false });
  const renderFailed = failure.path === assignedPath && failure.failed;

  // Desktop zoom: wheel + Mac trackpad pinch (reported as a ctrlKey wheel).
  // React's onWheel is passive so preventDefault() there can't stop the page
  // from scrolling/zooming — attach a native non-passive listener instead.
  // Reads the config via ref and the latest transform from the store so the
  // listener never goes stale without re-binding every render.
  const activeConfigRef = useRef(activeConfig);
  useEffect(() => { activeConfigRef.current = activeConfig; }, [activeConfig]);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const onWheel = (e: WheelEvent) => {
      const cfg = activeConfigRef.current;
      if (!cfg) return;
      e.preventDefault();
      // Trackpad pinch sends small deltas with ctrlKey; a mouse wheel sends
      // large ones — scale the exponent so both feel natural.
      const k = e.ctrlKey ? 0.01 : 0.0015;
      const st = useAvatarPipStore.getState();
      const cur = st.transforms[cfg.path] ?? DEFAULT_TRANSFORM;
      const zoom = Math.min(4, Math.max(0.3, cur.zoom * Math.exp(-e.deltaY * k)));
      st.setTransform(cfg.path, { ...cur, zoom });
    };
    frame.addEventListener("wheel", onWheel, { passive: false });
    return () => frame.removeEventListener("wheel", onWheel);
  }, [visible]);

  // Character framing for the active model: live pinch value wins, else the
  // stored per-model transform, else default.
  const storedTransform = (activeConfig && transforms[activeConfig.path]) || DEFAULT_TRANSFORM;
  const effectiveTransform = liveTransform ?? storedTransform;

  // Shared TTS analyser (call, streaming voice, or preview) — never a page-local
  // AudioContext. Prefers the call/preview analyser, falls back to the shared
  // output pipeline's analyser (TASK-454a singleton).
  const getAnalyser = useCallback((): AnalyserNode | null => {
    return outputAnalyserRef.current ?? audioOutput.outputRef.current?.outputAnalyser ?? null;
  }, [outputAnalyserRef, audioOutput]);

  // On first show on a narrow screen, default to the small preset so the
  // window can't cover the bottom composer. (Placement itself is derived, not
  // stored — see effectivePos below — so there's no multi-effect race.)
  useEffect(() => {
    if (!visible) return;
    if (!moved && isNarrow() && size !== "small") setSize("small");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // Re-render on viewport resize (so an auto-corner window re-derives its
  // corner) and re-clamp a committed position — reading current state from the
  // store rather than closure, so `pos` is NOT an effect dependency. On iOS the
  // address bar show/hide fires rapid resizes; keeping pos out of the deps
  // avoids a setPos → re-render → setPos feedback storm.
  const [, bumpResize] = useState(0);
  useEffect(() => {
    if (!visible) return;
    const onResize = () => {
      bumpResize((n) => n + 1);
      const st = useAvatarPipStore.getState();
      if (st.pos.x < 0) return; // auto-corner: derived fresh, nothing to clamp
      const d = st.customSize ?? PIP_SIZES[st.size];
      const { x, y } = clampToViewport(st.pos.x, st.pos.y, d.w, d.h);
      if (x !== st.pos.x || y !== st.pos.y) st.setPos({ x, y }, true);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [visible]);

  // Re-clamp once when the size preset changes (committed positions only).
  useEffect(() => {
    if (!visible || pos.x < 0) return;
    const { x, y } = clampToViewport(pos.x, pos.y, dims.w, dims.h);
    if (x !== pos.x || y !== pos.y) setPos({ x, y }, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size]);

  // --- Frame gestures: 1 pointer = move window, 2 pointers = pinch the model
  // (zoom from finger spread, pan from midpoint travel). Defined as plain
  // closures so they always read the current dims / activeConfig / transform. ---
  // Shared pointer-down bookkeeping. `el` is the gesture layer (its rect == the
  // window rect). Started from beginGesture (via the window listener) so a press
  // only begins a gesture when it lands on a drawn character pixel — the
  // transparent parts of the box stay click-through.
  const pointerDownCore = (e: PointerEvent, el: HTMLElement) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.current.size === 1) {
      if (e.shiftKey && activeConfig) {
        // Shift+drag pans the character within the window (desktop equivalent
        // of the two-finger pan).
        panDragState.current = { active: true, sx: e.clientX, sy: e.clientY, start: effectiveTransform };
      } else {
        const rect = el.getBoundingClientRect();
        moveState.current = { active: true, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
        setDragPos({ x: rect.left, y: rect.top });
      }
    } else if (pointers.current.size === 2) {
      // Second finger down: abandon window-move, start pinch from current framing.
      moveState.current.active = false;
      setDragPos(null);
      const [a, b] = [...pointers.current.values()];
      pinchState.current = {
        active: true,
        startDist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        startMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        start: effectiveTransform,
      };
    }
  };

  // Claim a press as a character gesture: make the layer interactive and capture
  // the pointer so all subsequent move/up land here (even as pointer-events
  // toggles back), then run the down bookkeeping.
  const beginGesture = (e: PointerEvent) => {
    const el = hitLayerRef.current;
    if (!el) return;
    el.style.pointerEvents = "auto";
    setHitInteractive(true);
    try { el.setPointerCapture(e.pointerId); } catch { /* noop */ }
    pointerDownCore(e, el);
  };
  // The window listener binds once per visible-effect; route through a ref so it
  // always calls the latest closure (fresh activeConfig / transform / dims).
  const beginGestureRef = useRef(beginGesture);
  useEffect(() => { beginGestureRef.current = beginGesture; });

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pinchState.current.active && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const p = pinchState.current;
      setLiveTransform({
        zoom: clamp(p.start.zoom * (dist / p.startDist), 0.3, 4),
        panX: p.start.panX + (mid.x - p.startMid.x),
        panY: p.start.panY + (mid.y - p.startMid.y),
      });
    } else if (panDragState.current.active) {
      const p = panDragState.current;
      setLiveTransform({
        zoom: p.start.zoom,
        panX: p.start.panX + (e.clientX - p.sx),
        panY: p.start.panY + (e.clientY - p.sy),
      });
    } else if (moveState.current.active) {
      setDragPos({ x: e.clientX - moveState.current.dx, y: e.clientY - moveState.current.dy });
    }
  };

  // When no gesture remains, hand the gesture layer back to click-through so the
  // transparent box stops intercepting the page.
  const finalizeIfIdle = () => {
    if (
      pointers.current.size === 0 &&
      !moveState.current.active &&
      !pinchState.current.active &&
      !panDragState.current.active
    ) {
      setHitInteractive(false);
      if (hitLayerRef.current) hitLayerRef.current.style.pointerEvents = "none";
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    try { hitLayerRef.current?.releasePointerCapture(e.pointerId); } catch { /* noop */ }

    if (pinchState.current.active) {
      // End the pinch once fewer than two fingers remain; commit per-model.
      if (pointers.current.size < 2) {
        pinchState.current.active = false;
        const live = liveTransformRef.current;
        if (live && activeConfig) setTransform(activeConfig.path, live);
        setLiveTransform(null);
        // Any leftover finger shouldn't jump the window — require a fresh touch.
        moveState.current.active = false;
        pointers.current.clear();
      }
    } else if (panDragState.current.active) {
      panDragState.current.active = false;
      const live = liveTransformRef.current;
      if (live && activeConfig) setTransform(activeConfig.path, live);
      setLiveTransform(null);
    } else if (moveState.current.active && pointers.current.size === 0) {
      moveState.current.active = false;
      const live = dragPos;
      setDragPos(null);
      if (live) setPos(clampToViewport(live.x, live.y, dims.w, dims.h), true);
    }

    finalizeIfIdle();
  };

  // Per-pixel click-through gate. A pointerdown anywhere is inspected in the
  // CAPTURE phase (before it reaches the page): if it lands on a drawn character
  // pixel (or the box has no model yet), we claim it as a drag/pinch; otherwise
  // we let it fall straight through to the chat behind the transparent box.
  // Presses on the always-interactive controls (data-pip-interactive) are never
  // stolen. Runs only while the PIP is visible.
  useEffect(() => {
    if (!visible) return;
    const onWinDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return; // primary button only
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-pip-interactive]")) return; // controls/resize/picker

      // A further pointer during an active gesture (second pinch finger) belongs
      // to that gesture even if it lands on a transparent pixel.
      const gesturing =
        pointers.current.size > 0 ||
        moveState.current.active ||
        pinchState.current.active ||
        panDragState.current.active;
      if (gesturing) {
        e.preventDefault();
        e.stopPropagation();
        beginGestureRef.current(e);
        return;
      }

      const frame = frameRef.current;
      if (!frame) return;
      const r = frame.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
        return; // outside the box entirely — not ours
      }
      const api = apiRef.current;
      // No model loaded yet → treat the whole box as grabbable (empty-state
      // window can still be moved); otherwise gate per drawn pixel.
      const hit = api ? api.hitTest(e.clientX, e.clientY) : true;
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        beginGestureRef.current(e);
      }
      // miss → the press falls through to whatever is behind the box.
    };
    window.addEventListener("pointerdown", onWinDown, true); // capture phase
    return () => window.removeEventListener("pointerdown", onWinDown, true);

  }, [visible]);

  // --- Resize handle (bottom-right corner) ---
  const onResizeDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch { /* noop */ }
    resizeState.current = { active: true, sx: e.clientX, sy: e.clientY, sw: dims.w, sh: dims.h };
    setLiveSize({ w: dims.w, h: dims.h });
  };
  const onResizeMove = (e: React.PointerEvent) => {
    if (!resizeState.current.active) return;
    const r = resizeState.current;
    setLiveSize({
      w: clamp(r.sw + (e.clientX - r.sx), MIN_W, window.innerWidth - 2 * PIP_MARGIN),
      h: clamp(r.sh + (e.clientY - r.sy), MIN_H, window.innerHeight - 2 * PIP_MARGIN),
    });
  };
  const onResizeUp = (e: React.PointerEvent) => {
    if (!resizeState.current.active) return;
    resizeState.current.active = false;
    try { (e.target as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* noop */ }
    const live = liveSize;
    setLiveSize(null);
    if (live) setCustomSize(live);
  };

  if (!visible) return null;

  const effectivePos = dragPos ?? (pos.x >= 0 ? pos : defaultCorner(dims.w, dims.h));
  const dragging = dragPos !== null;

  return (
    <div
      ref={frameRef}
      className="group fixed z-[100] select-none"
      style={{
        left: effectivePos.x,
        top: effectivePos.y,
        width: dims.w,
        height: dims.h,
        transition: dragging ? "none" : "left 180ms ease, top 180ms ease, width 160ms ease, height 160ms ease",
        // The frame itself never intercepts the page — click-through by default.
        // Children opt back in: the character (per-pixel, via the gesture layer)
        // and the always-interactive controls.
        pointerEvents: "none",
      }}
    >
      {/* Renderer — transparent background, fills the overlay. pointer-events
          none so it never blocks the page; hit-testing is per-pixel below. */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        {activeConfig ? (
          <PipErrorBoundary
            key={activeConfig.path}
            onError={() => setFailure({ path: activeConfig.path, failed: true })}
            fallback={
              <div className="absolute inset-0 grid place-items-center px-3 text-center">
                <p className="rounded-md bg-slate-900/70 px-2 py-1 text-caption leading-snug text-white/50">
                  Live2D avatar unavailable. Check the optional Cubism runtime and model.
                </p>
              </div>
            }
          >
            {!renderFailed && (
              <Live2DCanvas
                config={activeConfig}
                getAnalyser={getAnalyser}
                transform={effectiveTransform}
                onReady={(api) => { apiRef.current = api; }}
              />
            )}
          </PipErrorBoundary>
        ) : (
          <div className="absolute inset-x-2 top-2 grid place-items-center text-center">
            <p className="rounded-md bg-slate-900/70 px-2 py-1 text-caption leading-snug text-white/50 backdrop-blur">
              {selectedBot
                ? `No avatar for ${selectedBot} — tap ⚙ to pick one`
                : "Select a bot"}
            </p>
          </div>
        )}
      </div>

      {/* Gesture layer — carries drag/pinch/pan. pointer-events flips to 'auto'
          only for the duration of a claimed character gesture (the window
          pointerdown listener gates presses per drawn pixel); otherwise 'none'
          so transparent areas of the box click through to the page. */}
      <div
        ref={hitLayerRef}
        className="absolute inset-0"
        style={{
          pointerEvents: hitInteractive ? "auto" : "none",
          touchAction: "none",
          cursor: dragging ? "grabbing" : "grab",
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />

      {/* Floating controls — subtle until hovered; always tappable on touch.
          In their own pill so they read over any background. */}
      <div
        data-pip-interactive
        className="pointer-events-auto absolute right-1 top-1 flex items-center gap-0.5 rounded-full bg-slate-900/55 px-1 py-0.5 opacity-0 backdrop-blur transition-opacity duration-150 group-hover:opacity-100 [@media(hover:none)]:opacity-60"
      >
        <button
          type="button"
          title="Assign model"
          className="grid place-items-center h-6 w-6 rounded-full text-white/70 hover:text-white hover:bg-white/15"
          onClick={() => setShowPicker((v) => !v)}
        >
          <Settings2 size={13} />
        </button>
        {activeConfig && (
          <button
            type="button"
            title="Reset framing"
            className="grid place-items-center h-6 w-6 rounded-full text-white/70 hover:text-white hover:bg-white/15"
            onClick={() => { setLiveTransform(null); setTransform(activeConfig.path, DEFAULT_TRANSFORM); }}
          >
            <Crosshair size={12} />
          </button>
        )}
        <button
          type="button"
          title="Cycle size preset"
          className="grid place-items-center h-6 w-6 rounded-full text-white/70 hover:text-white hover:bg-white/15"
          onClick={() => cycle()}
        >
          <Maximize2 size={12} />
        </button>
        <button
          type="button"
          title="Hide avatar"
          className="grid place-items-center h-6 w-6 rounded-full text-white/70 hover:text-white hover:bg-white/15"
          onClick={() => selectedBot && setVisibleForBot(selectedBot, false)}
        >
          <X size={13} />
        </button>
      </div>

      {/* Assignment picker popover */}
      {showPicker && (
        <div
          data-pip-interactive
          className="pointer-events-auto absolute right-1 top-9 max-h-[75%] w-40 overflow-y-auto rounded-xl border border-white/15 bg-slate-900/95 p-1 shadow-2xl backdrop-blur"
        >
          <div className="px-2 py-1 text-caption uppercase tracking-wide text-white/40">
            Model for {selectedBot || "—"}
          </div>
          <button
            type="button"
            disabled={!selectedBot}
            className="w-full rounded-md px-2 py-1 text-left text-caption text-white/50 hover:bg-white/10 disabled:opacity-40"
            onClick={() => {
              if (selectedBot) assignMutation.mutate({ botSlug: selectedBot, modelPath: "" });
              setShowPicker(false);
            }}
          >
            None (hide)
          </button>
          {(models ?? []).map((m) => (
            <button
              key={m.path}
              type="button"
              disabled={!selectedBot}
              className={`w-full rounded-md px-2 py-1 text-left text-caption hover:bg-white/10 disabled:opacity-40 ${
                m.path === assignedPath ? "bg-cyan-500/20 text-cyan-200" : "text-white/70"
              }`}
              onClick={() => {
                if (selectedBot) assignMutation.mutate({ botSlug: selectedBot, modelPath: m.path });
                setShowPicker(false);
              }}
            >
              {m.name}
            </button>
          ))}
        </div>
      )}

      {/* Resize handle — drag the bottom-right corner to size the window freely.
          Its own pointer capture so it never triggers window-move/pinch. */}
      <div
        data-pip-interactive
        title="Resize window"
        className="pointer-events-auto absolute bottom-0 right-0 grid h-6 w-6 cursor-nwse-resize place-items-end p-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 [@media(hover:none)]:opacity-40"
        style={{ touchAction: "none" }}
        onPointerDown={onResizeDown}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeUp}
        onPointerCancel={onResizeUp}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" className="text-white/70">
          <path d="M9 1 L1 9 M9 5 L5 9" stroke="currentColor" strokeWidth="1.2" fill="none" strokeLinecap="round" />
        </svg>
      </div>
    </div>
  );
}
