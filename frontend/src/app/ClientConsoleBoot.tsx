"use client";

import { useEffect } from "react";
import { installClientConsoleCapture } from "@/lib/clientConsoleLog";
import { installScrollLockDiagnostics } from "./chat/viewport/scrollLockDiagnostics";
import { installGlobalErrorNotifier } from "./notifications/installGlobalErrorNotifier";
import { installGlobalFetchNotifier } from "./notifications/installGlobalFetchNotifier";

/**
 * Hooks console.log/info/warn/error/debug + window error/unhandledrejection
 * into the in-memory ring buffer that powers the Debug panel. Runs once,
 * synchronously on first client render, so logs from boot are captured.
 */
export default function ClientConsoleBoot() {
  // Install during render so we patch console BEFORE other client effects run.
  // The function is idempotent — safe to call on every render — but we still
  // gate it behind a window check for SSR safety.
  if (typeof window !== "undefined") {
    installClientConsoleCapture();
    installScrollLockDiagnostics();
    installGlobalErrorNotifier();
    installGlobalFetchNotifier();
  }
  useEffect(() => {
    // No-op — installation already happened above. Effect is here so React
    // sees this as a real component lifecycle for HMR/reconciliation.
  }, []);
  return null;
}
