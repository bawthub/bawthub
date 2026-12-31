"use client";

import { useEffect, useState } from "react";
import { hasCapability, inNativeShell, shellInfo } from "@/lib/nativeShell";

/**
 * Whether the phone app hears dictation itself, and whether that app is new
 * enough to send by itself after a pause (TASK-4823). An older one would end
 * the dictation at the pause without saying so.
 */
export function useShellDictation(): { native: boolean; canAutoSend: boolean } {
  const [shell, setShell] = useState({ native: false, canAutoSend: true });
  useEffect(() => {
    if (!inNativeShell()) return;
    let live = true;
    void shellInfo().then((info) => {
      const native = hasCapability(info, "dictate");
      if (live) setShell({ native, canAutoSend: !native || hasCapability(info, "dictateAutoSend") });
    });
    return () => { live = false; };
  }, []);
  return shell;
}
