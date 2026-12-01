import { useLayoutEffect, type RefObject } from "react";
import { usePreference } from "@/lib/preferences";
import { hasFollowRoom, type FollowRoomHold } from "./viewport/contentFloor";

export const DEFAULT_TOOL_COLLAPSE_MOTION = true;

export function useToolCollapseMotion() {
  return usePreference<boolean>("chat-tool-collapse-motion", DEFAULT_TOOL_COLLAPSE_MOTION);
}

/** Keep already queued frames on the stable scroll callback, with the latest setting. */
export function useSyncToolCollapseMotion(
  motionRef: RefObject<boolean>,
  holdRef: RefObject<FollowRoomHold | null>,
  correctScroll: () => void,
) {
  const [motion] = useToolCollapseMotion();
  useLayoutEffect(() => {
    motionRef.current = motion;
    // Clearing a running descent must still pass the usual gesture and mode guards.
    if (!motion && hasFollowRoom(holdRef.current)) correctScroll();
  }, [motionRef, motion, holdRef, correctScroll]);
}
