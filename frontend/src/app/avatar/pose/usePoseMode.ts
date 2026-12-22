/**
 * TASK-3511: the avatar viewer's pose mode state, kept out of the viewer:
 * on/off, the selected joint, which figures show, the camera framing for both
 * figures, and the saved animations (handed to the driver for playback).
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { PoseBone } from "@/lib/avatarPoseAnimation";
import { PoseDriver } from "./poseDriver";
import type { PoseFraming, PoseView } from "./PoseLayer";
import { deletePoseAnimation, usePoseAnimations } from "./poseAnimations";
import { setClipDraft, setSavedDraft } from "./PoseBar";
import { clipAsKeys } from "../clipEdit/clipEdit";

const NARROW = "(max-width: 767px)";

function subscribeNarrow(cb: () => void) {
  const mq = window.matchMedia?.(NARROW);
  mq?.addEventListener("change", cb);
  return () => mq?.removeEventListener("change", cb);
}
/** TASK-3753: whether her own body shows the joint dots, kept in this browser. */
const JOINTS_KEY = "bawthub.avatar.poseJointsOnModel";
const readJoints = () => { try { return localStorage.getItem(JOINTS_KEY) === "1"; } catch { return false; } };

const isNarrow = () => !!window.matchMedia?.(NARROW).matches;

export function usePoseMode(isVrm: boolean) {
  const [driver] = useState(() => new PoseDriver());
  const [posing, setPosingState] = useState(false);
  const [selected, setSelected] = useState<PoseBone | null>(null);
  const [phoneView, setPhoneView] = useState<PoseView>("stick");
  const [showJoints, setShowJointsState] = useState(readJoints);
  const setShowJoints = useCallback((on: boolean) => {
    setShowJointsState(on);
    try { localStorage.setItem(JOINTS_KEY, on ? "1" : "0"); } catch { /* private mode */ }
  }, []);
  const [framing, setFraming] = useState<PoseFraming | null>(null);
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow, () => false);
  const saved = usePoseAnimations(isVrm);

  useEffect(() => { driver.setLibrary(saved); }, [driver, saved]);

  const setPosing = useCallback((on: boolean) => {
    if (on) driver.startEditing(); else driver.stopEditing();
    setPosingState(on && driver.editing);
    if (!on) setFraming(null);
  }, [driver]);

  // Pose mode is VRM-only; switching or unloading the model ends editing,
  // which ends pose mode here too.
  useSyncExternalStore(driver.subscribe, driver.snapshot, driver.snapshot);
  const active = posing && isVrm && driver.editing;

  // TASK-3655 / TASK-3662: open any clip in the editor as keys, at once.
  const editClip = useCallback((clip: { clipId: string; label: string; slot?: string }) => {
    const opened = clipAsKeys(clip.clipId, clip.label, clip.slot);
    if (!opened) return;
    setClipDraft(opened.source, opened.anim);
    setPosing(true);
  }, [setPosing]);

  // TASK-3664: edit/delete a saved animation from any list that shows it.
  const editSaved = useCallback((name: string) => {
    const anim = saved.find((a) => a.name === name);
    if (!anim) return;
    setSavedDraft(anim);
    // The editor reads the draft when it mounts; reopen it if it's already up.
    if (posing) { setPosing(false); setTimeout(() => setPosing(true), 0); } else setPosing(true);
  }, [saved, posing, setPosing]);
  const deleteSaved = useCallback(async (name: string) => {
    const anim = saved.find((a) => a.name === name);
    if (!anim || !window.confirm(`Delete the animation “${anim.name}”?`)) return false;
    return deletePoseAnimation(anim.id);
  }, [saved]);
  const savedNames = useMemo(() => new Set(saved.map((a) => a.name)), [saved]);

  return {
    driver,
    editClip,
    editSaved,
    deleteSaved,
    savedNames,
    posing: active,
    setPosing,
    selected,
    setSelected,
    view: narrow ? phoneView : ("both" as PoseView),
    setView: setPhoneView,
    showJoints,
    setShowJoints,
    narrow,
    framing: active ? framing : null,
    setFraming,
    saved,
  };
}
