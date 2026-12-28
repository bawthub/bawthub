"use client";

/**
 * TASK-3511: the pose mode bar that takes the chat box's place while posing:
 * the selected joint, the keyframe track, playback and saving. The pose
 * itself lives on the model (PoseDriver); this keeps the keyframes.
 */
import { confirmAction } from "@/lib/ui/confirmAction";
import { hasOpenOverlay } from "@/lib/ui/overlayStack";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Diamond, Pause, Play, Plus, Repeat, RotateCcw, Save, Trash2, Waypoints, X } from "lucide-react";
import {
  BONE_LABEL, MAX_DURATION, KEY_SNAP, NAME_MAX, retimeKey, sampleHips, samplePose, withKey,
  type PoseAnimation, type PoseBone, type PoseKey,
} from "@/lib/avatarPoseAnimation";
import { busyClick } from "@/lib/pressFeedback";
import type { PoseDriver } from "./poseDriver";
import type { PoseView } from "./PoseLayer";
import { isMovable } from "./poseIk";
import { RING_ACTIVE, RING_COLOR, ringMotions } from "./poseRings";
import { clipAsKeys, revertClipOverride, saveClipOverride, type ClipSource } from "../clipEdit/clipEdit";
import { getActiveMotion } from "../clipReview/activeMotion";
import { clipOverrides } from "../clipEdit/clipOverrides";
import { deletePoseAnimation, savePoseAnimation, type SavedPoseAnimation } from "./poseAnimations";

const BTN = "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[9px] border px-2.5 text-caption transition-colors disabled:opacity-40";
const OFF = "border-white/12 bg-white/5 text-slate-300 hover:text-white";
/** Phone: the header buttons get a full 44 px touch target. */
const TOUCH = "max-sm:h-11 max-sm:min-w-11";
const ON = "border-cyan-300/50 bg-cyan-300/15 text-cyan-100";

interface Draft {
  keys: PoseKey[];
  duration: number;
  loop: boolean;
  name: string;
  openId: string | null;
  /** TASK-3655: "linear" for a clip opened as keys. */
  interp?: "ease" | "linear";
  /** TASK-3655: the idle clip this draft edits; saving stores it as that clip's override. */
  source?: ClipSource;
}

/** TASK-3662: her clips in the Animation menu, by the slot they play in. */
const CLIP_PREFIX = "clip:";
const CLIP_GROUPS: { slot: string; label: string }[] = [
  { slot: "idle", label: "Her idle clips" },
  { slot: "listening", label: "Her listening clips" },
  { slot: "thinking", label: "Her thinking clips" },
  { slot: "talking", label: "Her talking clips" },
  { slot: "gesture", label: "Her gestures" },
];

const NEW_DRAFT: Draft = { keys: [], duration: 3, loop: false, name: "", openId: null };
/** The work in progress survives leaving and re-entering pose mode. */
let keptDraft: Draft = NEW_DRAFT;

/** TASK-3664: open a saved animation in the editor the next time pose mode opens. */
export function setSavedDraft(anim: SavedPoseAnimation): void {
  keptDraft = { keys: anim.keys, duration: anim.duration, loop: anim.loop, name: anim.name, openId: anim.id };
}

/** TASK-3655: open a clip's keys in the editor the next time pose mode opens. */
export function setClipDraft(source: ClipSource, anim: PoseAnimation): void {
  keptDraft = { keys: anim.keys, duration: anim.duration, loop: anim.loop, name: anim.name, openId: null, interp: anim.interp, source };
}

export default function PoseBar({ driver, selected, view, onView, showJoints, onShowJoints, narrow, saved, onExit }: {
  driver: PoseDriver;
  selected: PoseBone | null;
  view: PoseView;
  onView: (view: PoseView) => void;
  /** The joint dots show on the model too, not only on the stick figure. */
  showJoints: boolean;
  onShowJoints: (on: boolean) => void;
  /** Phone width: one figure at a time, with a toggle. */
  narrow: boolean;
  saved: SavedPoseAnimation[];
  onExit: () => void;
}) {
  useSyncExternalStore(driver.subscribe, driver.snapshot, driver.snapshot);
  useSyncExternalStore(clipOverrides.subscribe, () => clipOverrides.version);
  const [draft, setDraft] = useState<Draft>(keptDraft);
  const [herClips] = useState(() => getActiveMotion()?.motion.clipCatalog() ?? []);
  useEffect(() => { keptDraft = draft; }, [draft]);
  const { keys, duration, loop, interp, source } = draft;
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ base: PoseKey[]; index: number } | null>(null);

  const anim = (): PoseAnimation => ({ name: draft.name, duration, loop, interp, keys });
  const keyAt = keys.findIndex((k) => Math.abs(k.t - playhead) < KEY_SNAP);
  /** Every joint works the same: click shows its rotate rings, Shift-drag
   *  moves it to a spot. Touch has no Shift, so it gets a Move toggle. */
  const touch = narrow || (typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches);
  const canMove = touch && isMovable(selected);
  const moving = canMove && driver.tool === "move";
  useEffect(() => { if (!touch && driver.tool === "move") driver.setTool("rotate"); }, [touch, driver]);
  // On a phone the stick figure can be up alone: then the model's joints aren't
  // on screen, and turning them on brings the model up.
  const jointsOn = showJoints && view !== "stick";
  const toggleJoints = () => {
    onShowJoints(!jointsOn);
    if (view === "stick") onView("model");
  };
  const motions = selected ? ringMotions(selected) : null;

  // Stop previewing when the bar goes away (pose mode off).
  useEffect(() => () => driver.stopPreview(), [driver]);

  // TASK-3655: an opened clip shows its own pose at the playhead, not wherever her motion was.
  useEffect(() => {
    if (!source || !keys.length) return;
    const a = { duration, loop, interp, keys };
    driver.setPose(samplePose(a, 0));
    driver.setHips(sampleHips(a, 0));
    // Once per opened clip; later seeks set the pose themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driver, source]);

  // Esc leaves pose mode (not while typing a name, or while a menu or popup is open to close first).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || hasOpenOverlay(window)) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, [contenteditable=true]")) return;
      onExit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onExit]);

  const seek = (t: number, list = keys) => {
    const at = Math.min(Math.max(0, t), duration);
    setPlayhead(at);
    if (!list.length) return;
    const a = { duration, loop, interp, keys: list };
    driver.setPose(samplePose(a, at));
    driver.setHips(sampleHips(a, at));
  };

  const stop = () => { driver.stopPreview(); setPlaying(false); };

  const play = () => {
    if (playing) { stop(); return; }
    if (!keys.length) return;
    setPlaying(true);
    driver.previewPlay(anim(), playhead, setPlayhead, () => setPlaying(false));
  };

  const addKey = () => {
    stop();
    setDraft((d) => ({ ...d, keys: withKey(d.keys, playhead, driver.capture(), driver.captureHips()) }));
  };

  const deleteKey = () => {
    if (keyAt < 0) return;
    stop();
    setDraft((d) => ({ ...d, keys: d.keys.filter((_, i) => i !== keyAt) }));
  };

  const timeFromX = (clientX: number) => {
    const r = trackRef.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return 0;
    return Math.round(((clientX - r.left) / r.width) * duration * 30) / 30;
  };

  const onKeyDown = (e: React.PointerEvent, index: number) => {
    e.stopPropagation();
    stop();
    // Capture on the track, not the diamond: a diamond's React key follows
    // its time, so it remounts as it moves and would drop the capture.
    trackRef.current?.setPointerCapture(e.pointerId);
    drag.current = { base: keys, index };
    seek(keys[index].t);
  };
  // Every move retimes from the keys as they were at pointer-down, so the
  // dragged key stays the same one even when it passes another.
  const onKeyMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const t = timeFromX(e.clientX);
    const next = retimeKey(d.base, d.index, t, duration);
    setDraft((cur) => ({ ...cur, keys: next }));
    setPlayhead(Math.min(Math.max(0, t), duration));
  };
  const onKeyUp = () => { drag.current = null; };

  const setDuration = (value: number) => {
    const last = keys.length ? keys[keys.length - 1].t : 0;
    const next = Math.min(MAX_DURATION, Math.max(0.5, last, Math.round(value * 10) / 10));
    setDraft((d) => ({ ...d, duration: next }));
    if (playhead > next) setPlayhead(next);
  };

  const open = (id: string) => {
    stop();
    if (!id) { setDraft({ ...NEW_DRAFT }); seek(0, []); return; }
    // TASK-3662: one of her own clips, any slot, opened at once as keys.
    if (id.startsWith(CLIP_PREFIX)) {
      const clip = herClips.find((c) => c.clipId === id.slice(CLIP_PREFIX.length));
      const opened = clip && clipAsKeys(clip.clipId, clip.label, clip.slot);
      if (!opened) return;
      setDraft({ keys: opened.anim.keys, duration: opened.anim.duration, loop: opened.anim.loop, name: opened.anim.name, openId: null, interp: opened.anim.interp, source: opened.source });
      setPlayhead(0);
      driver.setPose(samplePose(opened.anim, 0));
      driver.setHips(sampleHips(opened.anim, 0));
      return;
    }
    const a = saved.find((s) => s.id === id);
    if (!a) return;
    setDraft({ keys: a.keys, duration: a.duration, loop: a.loop, name: a.name, openId: a.id });
    setPlayhead(0);
    driver.setPose(samplePose(a, 0));
    driver.setHips(sampleHips(a, 0));
  };

  const save = async () => {
    if (source) {
      setBusy(true);
      await saveClipOverride(source, { name: draft.name, duration, loop, interp: "linear", keys });
      setBusy(false);
      return;
    }
    const name = draft.name.trim();
    if (!name || !keys.length) return;
    setBusy(true);
    const row = await savePoseAnimation({ name, duration, loop, keys });
    setBusy(false);
    if (row) { setDraft((d) => ({ ...d, name: row.name, openId: row.id })); setNaming(false); }
  };

  const revert = async () => {
    if (!source || !(await confirmAction({
      title: `Revert ${source.label} to the original clip?`,
      confirmLabel: "Revert clip",
      tone: "warn",
    }))) return;
    if (await revertClipOverride(source.modelPath, source.clipId, source.label)) { setDraft({ ...NEW_DRAFT }); onExit(); }
  };

  const remove = async () => {
    if (!draft.openId) return;
    if (!(await confirmAction({ title: `Delete the animation “${draft.name}”?`, confirmLabel: "Delete animation" }))) return;
    if (await deletePoseAnimation(draft.openId)) setDraft({ ...NEW_DRAFT });
  };

  const pct = (t: number) => `${(t / duration) * 100}%`;

  return (
    <div
      data-pose-bar=""
      className="pointer-events-auto mx-auto mb-2 w-full max-w-[60rem] px-3"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <div className="rounded-[14px] border border-white/12 bg-slate-950/90 px-3 py-2.5 backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 truncate text-body font-semibold text-slate-100">
            {selected ? BONE_LABEL[selected] : "No joint selected"}
          </span>
          {(!selected || moving) && (
            <span className="hidden text-caption text-slate-400 sm:inline">
              {!selected ? (touch ? "tap a joint dot to pose it" : "click a joint to rotate it · Shift-drag a joint to move it · Esc to leave")
                : "drag the arrows to move it · the joints above it follow"}
            </span>
          )}
          {selected && !touch && (
            // Its own line under the ring legend, so a long legend never pushes the buttons to a new row.
            <span className="order-last basis-full text-caption text-slate-400">Shift-drag any joint to move it · Shift+arrows nudge it along her left/right and up/down, Shift+Ctrl+↑↓ forward/back</span>
          )}
          {motions && !moving && (
            <span aria-label="What each ring does" className="order-last flex basis-full flex-wrap items-center gap-x-2.5 gap-y-1 text-caption text-slate-300 sm:order-none sm:basis-auto">
              {(["X", "Y", "Z", "E"] as const).map((axis) => {
                const lit = driver.ringAxis === axis;
                return (
                  <span key={axis} className={`inline-flex items-center gap-1 ${lit ? "font-semibold text-white" : ""}`}>
                    <span
                      aria-hidden
                      className={`inline-block h-2.5 w-2.5 rounded-full ${axis === "E" ? "border-2 bg-transparent" : ""}`}
                      style={axis === "E" ? { borderColor: lit ? RING_ACTIVE : RING_COLOR.E } : { background: lit ? RING_ACTIVE : RING_COLOR[axis] }}
                    />
                    {axis === "E" ? `outer ring: ${motions.E}` : motions[axis]}
                  </span>
                );
              })}
            </span>
          )}
          {canMove && (
            <div role="group" aria-label="Drag to" className="inline-flex shrink-0 rounded-full border border-white/10 bg-slate-900/60 p-0.5">
              {(["move", "rotate"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={driver.tool === t}
                  onClick={() => driver.setTool(t)}
                  className={`rounded-full px-2.5 py-1 text-caption max-sm:min-h-9 ${driver.tool === t ? "bg-cyan-300/15 text-cyan-100" : "text-slate-400"}`}
                >
                  {t === "move" ? "Move" : "Rotate"}
                </button>
              ))}
            </div>
          )}
          {narrow && (
            <div role="group" aria-label="Figure" className="inline-flex shrink-0 rounded-full border border-white/10 bg-slate-900/60 p-0.5">
              {(["model", "stick"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  onClick={() => onView(v)}
                  className={`rounded-full px-2.5 py-1 text-caption ${view === v ? "bg-cyan-300/15 text-cyan-100" : "text-slate-400"}`}
                >
                  {v === "model" ? "Model" : "Stick"}
                </button>
              ))}
            </div>
          )}
          <span className="flex-1" />
          <button type="button" aria-pressed={jointsOn} aria-label="Joints on model" title="Show the joints on the model too" className={`${BTN} ${jointsOn ? ON : OFF} ${TOUCH}`} onClick={toggleJoints}>
            <Waypoints className="h-3.5 w-3.5" /> Joints
          </button>
          <button type="button" aria-label="Reset joint" title="Reset joint" className={`${BTN} ${OFF} ${TOUCH}`} disabled={!selected} onClick={() => { stop(); if (selected) driver.resetJoint(selected); }}>
            <RotateCcw className="h-3.5 w-3.5" /> <span className="sm:hidden">Joint</span><span className="hidden sm:inline">Reset joint</span>
          </button>
          <button type="button" aria-label="Reset pose" title="Reset pose" className={`${BTN} ${OFF} ${TOUCH}`} onClick={() => { stop(); driver.setPose(driver.entryPose()); driver.setHips(null); }}>
            <RotateCcw className="h-3.5 w-3.5" /> <span className="sm:hidden">Pose</span><span className="hidden sm:inline">Reset pose</span>
          </button>
          <button type="button" aria-label="Leave pose mode" title="Leave pose mode (Esc)" className={`${BTN} ${OFF} ${TOUCH} px-2`} onClick={onExit}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div
          ref={trackRef}
          data-pose-track=""
          className="relative my-2 h-9 cursor-pointer touch-none rounded-lg border border-white/10 bg-white/[0.03]"
          onPointerDown={(e) => { stop(); seek(timeFromX(e.clientX)); }}
          onPointerMove={onKeyMove}
          onPointerUp={onKeyUp}
          onPointerCancel={onKeyUp}
          onLostPointerCapture={onKeyUp}
        >
          {keys.map((k, i) => (
            <button
              key={`${i}-${k.t}`}
              type="button"
              aria-label={`Keyframe at ${k.t.toFixed(2)} seconds`}
              className="absolute top-1/2 -ml-2.5 -mt-2.5 flex h-5 w-5 touch-none items-center justify-center"
              style={{ left: pct(k.t) }}
              onPointerDown={(e) => onKeyDown(e, i)}
            >
              <Diamond className={`h-4 w-4 ${i === keyAt ? "fill-fuchsia-300 text-fuchsia-200" : "fill-cyan-400 text-cyan-300"}`} />
            </button>
          ))}
          <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white" style={{ left: pct(playhead) }} />
          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-caption text-slate-400">
            {playhead.toFixed(1)}s / {duration.toFixed(1)}s
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={`${BTN} ${OFF}`} disabled={!keys.length} onClick={play}>
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />} {playing ? "Stop" : "Play"}
          </button>
          <button type="button" aria-pressed={loop} aria-label="Loop" title="Loop" className={`${BTN} ${loop ? ON : OFF}`} onClick={() => setDraft((d) => ({ ...d, loop: !d.loop }))}>
            <Repeat className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Loop</span>
          </button>
          <button type="button" className={`${BTN} ${ON}`} onClick={addKey}>
            <Plus className="h-3.5 w-3.5" /> {keyAt >= 0 ? "Update key" : "Keyframe"}
          </button>
          <button type="button" aria-label="Delete key" title="Delete key" className={`${BTN} ${OFF}`} disabled={keyAt < 0} onClick={deleteKey}>
            <Trash2 className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Delete key</span>
          </button>
          <label className="inline-flex items-center gap-1 text-caption text-slate-400">
            <span className="hidden sm:inline">Length</span>
            <input
              type="number"
              min={0.5}
              max={MAX_DURATION}
              step={0.5}
              aria-label="Length in seconds"
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value))}
              className="h-8 w-16 rounded-[9px] border border-white/12 bg-white/5 px-2 text-caption text-slate-100"
            />
            s
          </label>
          <span className="flex-1" />
          {source ? (
            <>
              <span className="truncate text-caption text-slate-300" title={`Editing the idle clip ${source.label}`}>Editing {source.label}</span>
              <button type="button" aria-label="Close clip" title="Stop editing this clip without saving" className={`${BTN} ${OFF} px-2`} onClick={() => { stop(); setDraft({ ...NEW_DRAFT }); }}>
                <X className="h-3.5 w-3.5" />
              </button>
              <button type="button" className={`${BTN} ${OFF}`} title="Play the original clip again" onClick={(event) => busyClick(event, () => revert())}>
                <RotateCcw className="h-3.5 w-3.5" /> Revert
              </button>
              <button type="button" className={`${BTN} ${ON}`} disabled={busy || !keys.length} title="Play your version instead of the original" onClick={() => void save()}>
                <Save className="h-3.5 w-3.5" /> Save<span className="hidden sm:inline"> clip</span>
              </button>
            </>
          ) : (<>
          <select
            aria-label="Animation"
            value={draft.openId ?? ""}
            onChange={(e) => open(e.target.value)}
            className="h-8 max-w-[12rem] rounded-[9px] border border-white/12 bg-slate-900 px-2 text-caption text-slate-200"
          >
            <option value="">New animation</option>
            {saved.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            {CLIP_GROUPS.map(({ slot, label }) => {
              const clips = herClips.filter((c) => c.slot === slot);
              return clips.length ? (
                <optgroup key={slot} label={label}>
                  {clips.map((c) => <option key={c.clipId} value={CLIP_PREFIX + c.clipId}>{clipOverrides.get(c.clipId) ? `✎ ${c.label} (edited)` : c.label}</option>)}
                </optgroup>
              ) : null;
            })}
          </select>
          {draft.openId && (
            <button type="button" aria-label="Delete animation" title="Delete this animation" className={`${BTN} ${OFF} px-2`} onClick={(event) => busyClick(event, () => remove())}>
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          {naming ? (
            <form className="inline-flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <input
                autoFocus
                value={draft.name}
                maxLength={NAME_MAX}
                placeholder="Animation name"
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                onKeyDown={(e) => { if (e.key === "Escape") setNaming(false); }}
                className="h-8 w-40 rounded-[9px] border border-white/12 bg-white/5 px-2 text-caption text-slate-100"
              />
              <button type="submit" className={`${BTN} ${ON}`} disabled={busy || !draft.name.trim() || !keys.length}>
                <Save className="h-3.5 w-3.5" /> Save
              </button>
            </form>
          ) : (
            <button type="button" className={`${BTN} ${OFF}`} disabled={!keys.length} onClick={() => setNaming(true)}>
              <Save className="h-3.5 w-3.5" /> Save<span className="hidden sm:inline"> as animation</span>…
            </button>
          )}
          </>)}
        </div>
      </div>
    </div>
  );
}
