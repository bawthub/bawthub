import { useCallback, useEffect, useState } from "react";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { HEALTH_CHANGED_WINDOW_EVENT, SERVICES_CHANGED_WINDOW_EVENT } from "@/lib/systemHealthApi";

type RestartOperation = {
  id: string;
  status: string;
  message?: string | null;
};

// "uncertain": llm-bawt still held its GPU fence at the deadline (TASK-1171).
const TERMINAL = ["completed", "failed", "timeout", "uncertain"];
const RESTART_WAIT_SEC = 25;
const RESTART_RETRY_MS = 2000;

/** TTS engine health + restart lifecycle (/v1/tts/admin/restart). */
export function useTtsRestart(backendServerUrl: string) {
  const [ttsUp, setTtsUp] = useState<boolean | null>(null);
  const [operation, setOperation] = useState<RestartOperation | null>(null);
  const [error, setError] = useState<string | null>(null);

  const url = useCallback((path: string) => `${backendServerUrl}${path}`, [backendServerUrl]);

  const refreshHealth = useCallback(async () => {
    if (!backendServerUrl) return;
    try {
      const response = await fetch(url("/v1/health"), { cache: "no-store" });
      if (response.ok) setTtsUp(Boolean(((await response.json()) as { tts_up?: boolean }).tts_up));
    } catch {
      // transient; next poll retries
    }
  }, [backendServerUrl, url]);

  // Read health and pick up an in-flight restart started elsewhere: on mount,
  // on app:resync and on a health verdict change. No timer (TASK-1184); a
  // restart this page follows re-reads health when it ends (below).
  const reconcile = useCallback(() => {
    if (!backendServerUrl) return;
    void refreshHealth();
    void fetch(url("/v1/tts/admin/restart"), { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((p: { operation: RestartOperation | null } | null) => p?.operation && setOperation(p.operation))
      .catch(() => undefined);
  }, [backendServerUrl, refreshHealth, url]);
  useEffect(() => {
    queueMicrotask(reconcile);
  }, [reconcile]);
  useLiveRefresh(reconcile, { windowEvents: [HEALTH_CHANGED_WINDOW_EVENT, SERVICES_CHANGED_WINDOW_EVENT /* TASK-3210: a container replaced without a verdict change */], enabled: !!backendServerUrl });

  // Follow a running restart to completion with one held request at a time:
  // the voice server answers when the restart ends (TASK-2109), or after
  // RESTART_WAIT_SEC so a proxy never times the request out.
  const followId = operation && !TERMINAL.includes(operation.status) ? operation.id : null;
  useEffect(() => {
    if (!followId) return;
    const controller = new AbortController();
    void (async () => {
      while (!controller.signal.aborted) {
        const asked = Date.now();
        try {
          const response = await fetch(url(`/v1/tts/admin/restart/${followId}?wait=${RESTART_WAIT_SEC}`),
            { cache: "no-store", signal: controller.signal });
          if (!response.ok) throw new Error(String(response.status));
          const next = (await response.json()) as RestartOperation;
          if (controller.signal.aborted) return;
          setOperation(next);
          if (TERMINAL.includes(next.status)) {
            void refreshHealth();
            return;
          }
          // A voice server without `wait` answers at once; don't spin on it.
          if (Date.now() - asked < 1000) throw new Error("not held");
        } catch {
          if (controller.signal.aborted) return;
          // An older voice server or a dropped request: back off, then retry.
          await new Promise((resolve) => window.setTimeout(resolve, RESTART_RETRY_MS));
        }
      }
    })();
    return () => controller.abort();
  }, [followId, refreshHealth, url]);

  const restart = useCallback(async () => {
    setError(null);
    try {
      const response = await fetch(url("/v1/tts/admin/restart"), { method: "POST" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = (payload as { detail?: unknown }).detail;
        throw new Error(
          detail && typeof detail === "object" && "message" in detail
            ? String((detail as { message: unknown }).message)
            : `Restart request failed (${response.status})`,
        );
      }
      setOperation(payload as RestartOperation);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Restart failed to start");
    }
  }, [url]);

  const busy = Boolean(operation && !TERMINAL.includes(operation.status));
  const failed = operation ? ["failed", "timeout"].includes(operation.status) : false;
  const uncertain = !error && operation?.status === "uncertain";
  return {
    ttsUp,
    busy,
    uncertain,
    restart,
    message: error ?? (failed || uncertain ? operation?.message || `Restart ended in ${operation?.status}` : null),
  };
}
