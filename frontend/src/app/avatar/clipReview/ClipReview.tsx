"use client";

import { useCallback, useEffect, useState } from "react";
import type { ClipTuning } from "@/lib/avatarClipTuning";
import ClipReviewBar from "./ClipReviewBar";
import { getActiveMotion, shownClips, subscribeActiveMotion, type ShownClips } from "./activeMotion";

/**
 * TASK-3589: the clip label wired to the motion driving the viewer. It
 * re-reads what is showing whenever the selector decides (that is when the
 * clip changes); a vote's effect applies to this window at once.
 */
export default function ClipReview({ botSlug, top, position }: { botSlug?: string | null; top?: number | string; position?: "fixed" | "absolute" }) {
  const [active, setActive] = useState(getActiveMotion);
  const [shown, setShown] = useState<ShownClips>(() => shownClips(getActiveMotion()));

  useEffect(() => subscribeActiveMotion(() => setActive(getActiveMotion())), []);
  useEffect(() => {
    if (!active) return undefined;
    // The first frames settle what is showing; decisions cover every later change.
    const settle = requestAnimationFrame(() => setShown(shownClips(active)));
    const off = active.motion.onDecision(() => requestAnimationFrame(() => setShown(shownClips(active))));
    // A gesture ending or a state change can switch the shown layer without a
    // decision; re-read when the pointer comes over the viewer to look.
    const reread = () => setShown((prev) => {
      const next = shownClips(active);
      return same(prev, next) ? prev : next;
    });
    document.addEventListener("pointerover", reread);
    return () => { cancelAnimationFrame(settle); off(); document.removeEventListener("pointerover", reread); };
  }, [active]);

  const onVote = useCallback<React.ComponentProps<typeof ClipReviewBar>["onVote"]>(async (vote) => {
    if (!active) return "No clip playing";
    try {
      const res = await fetch("/api/avatar/clip-votes", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...vote, modelPath: active.modelPath, ...(botSlug ? { botSlug } : {}) }),
      });
      if (!res.ok) return ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "Vote not saved";
      const { tuning } = (await res.json()) as { tuning: ClipTuning };
      active.motion.setTuning(vote.clipId, tuning);
      return null;
    } catch {
      return "Vote not saved";
    }
  }, [active, botSlug]);

  if (!active) return null;
  return <ClipReviewBar current={shown.current} previous={shown.previous} top={top} position={position} onVote={onVote} />;
}

function same(a: ShownClips, b: ShownClips): boolean {
  const key = (n: ShownClips["current"]) => (n ? `${n.clipId}|${n.slot}|${n.speed}|${n.decisionId ?? ""}` : "");
  return key(a.current) === key(b.current) && key(a.previous) === key(b.previous);
}
