"use client";

import { useCallback, useSyncExternalStore } from "react";
import { isComposerSubmitPending, subscribeComposerSubmit } from "@/lib/composerSubmitGate";

/** True while a composer send for `botId` is still consuming the draft/images. */
export function useComposerSubmitPending(botId: string): boolean {
  const getSnapshot = useCallback(() => isComposerSubmitPending(botId), [botId]);
  return useSyncExternalStore(subscribeComposerSubmit, getSnapshot, () => false);
}
