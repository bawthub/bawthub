"use client";

import { useEffect, useState } from "react";
import { hasCapability, inNativeShell, shellInfo, type ShellInfo } from "@/lib/nativeShell";

interface ShellDictation {
  native: boolean;
  canAutoSend: boolean;
  /** The phone app this runs in, once it has said; null in a browser. */
  app: ShellInfo | null;
}

/**
 * Whether the phone app hears dictation itself, and whether that app can
 * send by itself after a pause (TASK-4823). One that can't would end
 * the dictation at the pause without saying so.
 */
export function useShellDictation(): ShellDictation {
  const [shell, setShell] = useState<ShellDictation>({ native: false, canAutoSend: true, app: null });
  useEffect(() => {
    if (!inNativeShell()) return;
    let live = true;
    void shellInfo().then((app) => {
      const native = hasCapability(app, "dictate");
      if (live) setShell({ native, canAutoSend: !native || hasCapability(app, "dictateAutoSend"), app });
    });
    return () => { live = false; };
  }, []);
  return shell;
}
