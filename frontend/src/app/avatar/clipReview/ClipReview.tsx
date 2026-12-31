"use client";

import { confirmAction } from "@/lib/ui/confirmAction";
import { apiError } from "@/lib/apiClient";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePreferences } from "@/lib/preferences";
import type { ClipTuning, NowPlaying } from "@/lib/avatarClipTuning";
import ClipReviewBar, { type BarOffset, type MyClipVote } from "./ClipReviewBar";
import { chatUploadImage } from "@/lib/uploads";
import { captureAvatarFrame, myVoteFromRow, type VoteRowLike } from "./clipShot";
import { getActiveMotion, onClipHoldRequest, shownClips, subscribeActiveMotion, type ActiveMotion, type ShownClips } from "./activeMotion";
import { clipOverrides } from "../clipEdit/clipOverrides";
import { revertClipOverride } from "../clipEdit/clipEdit";
import { canStepBack, heldClip, loopShowing, stepBack, stepForward, type Browse } from "./clipBrowse";
import { PHONE_QUERY } from "./clipTransport";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/** Browsing that starts on `clipId`, any idle clip this body has. */
function browseFrom({ motion: { review } }: ActiveMotion, clipId: string): Browse | null {
  const history = review.idleHistory();
  return loopShowing(history, [...history, ...review.idleClips()].find((c) => c.clipId === clipId) ?? { clipId, label: clipId });
}

/**
 * TASK-3589: the clip label wired to the motion driving the viewer. It
 * re-reads what is showing whenever the shown clip changes; a vote's effect
 * applies to this window at once. TASK-3626: Back/Forward hold an idle clip
 * so it can be watched and rated; TASK-3642: Loop holds the one showing. Play
 * goes back to automatic clips.
 */
export default function ClipReview({ botSlug, top, position, boxHeight, onEdit, onFixedRow }: {
  botSlug?: string | null; top?: number | string; position?: "fixed" | "absolute";
  boxHeight?: number;
  /** TASK-3655: open the idle clip showing now in the pose editor. */
  onEdit?: (clip: NowPlaying) => void;
  onFixedRow?: React.ComponentProps<typeof ClipReviewBar>["onFixedRow"];
}) {
  const [active, setActive] = useState(getActiveMotion);
  const [offset, setOffset] = useBarOffset(position ?? "absolute");
  const [shown, setShown] = useState<ShownClips>(() => shownClips(getActiveMotion()));
  // Browsing belongs to one motion; a new model starts fresh.
  const [browsing, setBrowsing] = useState<{ motion: unknown; b: Browse } | null>(null);
  // The motion says what is held. A hold it let go of (its idle pack loaded late) ends the browsing;
  // one this bar didn't start (the bar was off, or the pose editor open) is taken over, so Play works.
  const heldId = active?.motion.review.heldId ?? null;
  const browse = !active || !heldId ? null
    : browsing?.motion === active.motion && heldClip(browsing.b)?.clipId === heldId ? browsing.b : browseFrom(active, heldId);
  const setBrowse = useCallback((b: Browse | null) => setBrowsing(b && active ? { motion: active.motion, b } : null), [active]);
  /** The dialog held its clip (no browsing was going on), so closing it lets go. */
  const askHeld = useRef(false);

  useEffect(() => subscribeActiveMotion(() => setActive(getActiveMotion())), []);
  useSyncExternalStore(clipOverrides.subscribe, () => clipOverrides.version);
  const edited = !!(shown.current && clipOverrides.get(shown.current.clipId));
  const onRevert = useCallback(async (clip: NowPlaying) => {
    const path = getActiveMotion()?.modelPath;
    if (path && await confirmAction({
      title: `Delete your edit of “${clip.label}”?`,
      description: "The original plays instead.",
      confirmLabel: "Delete edit",
    })) void revertClipOverride(path, clip.clipId, clip.label);
  }, []);

  // TASK-3639: this person's votes on the model, so the bar marks clips already rated.
  // Read once per model (page load); the vote replies keep it current after that.
  const modelPath = active?.modelPath ?? null;
  const [votesOf, setVotesOf] = useState<{ modelPath: string | null; votes: Record<string, MyClipVote> }>({ modelPath: null, votes: {} });
  const myVotes = votesOf.modelPath === modelPath ? votesOf.votes : {};
  const setMyVotes = useCallback((update: (m: Record<string, MyClipVote>) => Record<string, MyClipVote>) => {
    setVotesOf((s) => ({ modelPath, votes: update(s.modelPath === modelPath ? s.votes : {}) }));
  }, [modelPath]);
  useEffect(() => {
    if (!modelPath) return undefined;
    const ctl = new AbortController();
    fetch(`/api/avatar/clip-votes?mine=1&modelPath=${encodeURIComponent(modelPath)}`, { credentials: "same-origin", signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { votes?: VoteRowLike[] } | null) => {
        const map: Record<string, MyClipVote> = {};
        // Newest first: the first row per clip is the current one.
        for (const v of body?.votes ?? []) if (!map[v.clipId]) map[v.clipId] = myVoteFromRow(v);
        setVotesOf({ modelPath, votes: map });
      })
      .catch(() => { /* the bar just shows no marks */ });
    return () => ctl.abort();
  }, [modelPath]);
  useEffect(() => {
    if (!active) return undefined;
    // The first frames settle what is showing; the motion reports every later change.
    const settle = requestAnimationFrame(() => setShown(shownClips(active)));
    const off = active.motion.review.onShownChange(() => setShown(shownClips(active)));
    return () => {
      cancelAnimationFrame(settle); off();
      // The bar went away with its form open: nothing else would let that clip go.
      if (askHeld.current) active.motion.review.holdIdle(null);
      askHeld.current = false;
    };
  }, [active]);

  const history = active?.motion.review.idleHistory() ?? [];
  const showingIdle = shown.current?.slot === "idle" ? shown.current.clipId : null;

  const go = useCallback((next: Browse | null): boolean => {
    const clip = heldClip(next);
    if (!active || !next || !clip) return false;
    if (!active.motion.review.holdIdle(clip.clipId)) return false;
    askHeld.current = false;
    setBrowse(next);
    setShown(shownClips(active));
    return true;
  }, [active, setBrowse]);

  const onBack = () => active && go(stepBack(browse, active.motion.review.idleHistory(), showingIdle));
  const onForward = () => active && go(stepForward(browse, active.motion.review.idleHistory(), showingIdle, active.motion.review.idleClips()));
  // TASK-3642: Loop holds exactly the clip showing, never a substitute.
  const onLoop = () => active && !browse && shown.current?.slot === "idle" && go(loopShowing(active.motion.review.idleHistory(), shown.current));
  // TASK-3639: a row in the feedback history loops that clip (any idle clip the body has).
  useEffect(() => onClipHoldRequest((clipId) => {
    if (!active) return false;
    return go(browseFrom(active, clipId));
  }), [active, go]);
  const onResume = useCallback(() => {
    if (!active) return;
    active.motion.review.holdIdle(null);
    askHeld.current = false;
    setBrowse(null);
    setShown(shownClips(active));
  }, [active, setBrowse]);

  /** The thumbs-down dialog keeps its idle clip on screen while the reason is written. */
  const onAsking = useCallback((target: NowPlaying | null) => {
    if (!active) return;
    if (target && target.slot === "idle") {
      if ((!browse || askHeld.current) && active.motion.review.holdIdle(target.clipId)) askHeld.current = true;
    } else if (askHeld.current) {
      askHeld.current = false;
      active.motion.review.holdIdle(null);
    }
    setShown(shownClips(active));
  }, [active, browse]);

  const onVote = useCallback<React.ComponentProps<typeof ClipReviewBar>["onVote"]>(async (vote) => {
    if (!active) return "No clip playing";
    const { image, ...fields } = vote;
    let imageAssetId = fields.imageAssetId;
    if (image) {
      try {
        imageAssetId = (await chatUploadImage(image, `clip-${vote.clipId}.jpg`, { source: "chat_upload" })).assetId;
      } catch {
        return "Screenshot not uploaded";
      }
    }
    try {
      const res = await fetch("/api/avatar/clip-votes", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...fields, ...(imageAssetId ? { imageAssetId } : {}), modelPath: active.modelPath, ...(botSlug ? { botSlug } : {}) }),
      });
      if (!res.ok) return (await apiError(res, "Vote not saved")).message;
      const { tuning, vote: row } = (await res.json()) as { tuning: ClipTuning; vote: VoteRowLike };
      active.motion.setTuning(vote.clipId, tuning);
      setMyVotes((m) => ({ ...m, [row.clipId]: myVoteFromRow(row) }));
      return null;
    } catch {
      return "Vote not saved";
    }
  }, [active, botSlug, setMyVotes]);

  if (!active) return null;
  return (
    <ClipReviewBar
      current={shown.current} previous={shown.previous} top={top} position={position} onVote={onVote}
      offset={offset} onOffset={setOffset} boxHeight={boxHeight} onFixedRow={onFixedRow}
      held={browse != null} heldId={heldClip(browse)?.clipId ?? null}
      onLoop={onLoop}
      canBack={canStepBack(browse, history, showingIdle)}
      canForward={active.motion.review.idleClips().length > 0}
      onBack={onBack} onForward={onForward} onResume={onResume} onAsking={onAsking}
      myVotes={myVotes} onCapture={captureAvatarFrame} onEdit={onEdit}
      edited={edited} onRevert={onRevert}
    />
  );
}
/**
 * TASK-3653/3661: the clip bar's on/off switch. It is a synced preference, so
 * the choice holds across reloads, tabs, the desktop window and devices until
 * the person changes it. Hidden until the saved choice has loaded, so an "off"
 * bar never flashes back on. Until someone chooses, a phone starts with it off,
 * because there it covers the face (TASK-4212); a device's older local choice
 * seeds the default too.
 */
const ON_PREF = ACCOUNT_PREF_KEYS.avatarClipBar;
const LEGACY_KEY = "bawthub.avatar.clipBar";

// Read while rendering, not after, so the bar never flashes on before the answer.
const isPhone = () => window.matchMedia(PHONE_QUERY).matches;
function onPhoneChange(changed: () => void): () => void {
  const media = window.matchMedia(PHONE_QUERY); // UI: a folding phone changes size when opened
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
}

function localChoice(): string | null {
  try { return localStorage.getItem(LEGACY_KEY); } catch { return null; }
}

export function useClipBar(): [boolean, () => void] {
  const { get, set, loading } = usePreferences();
  const phone = useSyncExternalStore(onPhoneChange, isPhone);
  const local = localChoice();
  const on = get<unknown>(ON_PREF, local ? local !== "off" : !phone) !== false;
  const toggle = useCallback(() => set(ON_PREF, !on), [set, on]);
  return [!loading && on, toggle];
}

/** TASK-3661: where the bar was dragged, kept apart for the browser page and the desktop window. */
function useBarOffset(where: "fixed" | "absolute"): [BarOffset | null, (o: BarOffset | null) => void] {
  const { get, set } = usePreferences();
  const key = where === "fixed" ? ACCOUNT_PREF_KEYS.avatarClipBarPosDesktop : ACCOUNT_PREF_KEYS.avatarClipBarPos;
  const raw = get<unknown>(key, null);
  const value = raw && typeof raw === "object" && typeof (raw as BarOffset).x === "number" && typeof (raw as BarOffset).y === "number" ? raw as BarOffset : null;
  return [value, useCallback((o: BarOffset | null) => set(key, o), [set, key])];
}
