"use client";

import { useEffect, useRef, useState } from "react";
import { providersApi } from "./useProviders";

/**
 * The two sign-ins that need no redirect back here, without any markup: the
 * account cards and first-run setup draw them differently.
 */

export type CliLoginPhase = "starting" | "code" | "completing" | "done";

/** Start → open the provider's page → paste its code. Starts on mount. */
export function useCliLogin(providerId: string, onDone?: () => void) {
  const [phase, setPhase] = useState<CliLoginPhase>("starting");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [startFailed, setStartFailed] = useState(false);
  const startedRef = useRef<string | null>(null);

  useEffect(() => {
    const run = `${providerId}:${attempt}`;
    if (startedRef.current === run) return; // StrictMode double-mount guard
    startedRef.current = run;
    void (async () => {
      try {
        const start = await providersApi.startCliLogin(providerId);
        if (startedRef.current !== run) return;
        setSessionId(start.session_id);
        setUrl(start.verification_uri);
        setPhase("code");
      } catch (e) {
        // Stay on "starting" so the error is visible until the user leaves.
        if (startedRef.current !== run) return;
        setStartFailed(true);
        setError(e instanceof Error ? e.message : "couldn't start login");
      }
    })();
  }, [providerId, attempt]);

  /** `restart`: a refused code is used up, so begin a new sign-in and keep the error on screen. */
  const complete = async ({ restart = false }: { restart?: boolean } = {}) => {
    if (!sessionId || !code.trim()) return;
    setError(null);
    setPhase("completing");
    try {
      await providersApi.completeCliLogin(providerId, sessionId, code.trim());
      setPhase("done");
      onDone?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "login failed");
      if (restart) {
        setCode("");
        setSessionId(null);
        setUrl(null);
        setAttempt((current) => current + 1);
      }
      setPhase("code");
    }
  };

  return { phase, url, code, setCode, error, startFailed, complete };
}

export type DeviceLoginStatus = "starting" | "pending" | "done" | "error";

/** Start → show a code to enter on the provider's page → poll until approved. Starts on mount. */
export function useDeviceLogin(providerId: string, onDone?: () => void) {
  const [userCode, setUserCode] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<DeviceLoginStatus>("starting");
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);
  const stopRef = useRef(false);
  // Callers often pass an inline onDone; keep it out of the effect's deps so a
  // parent re-render can't tear down the poll loop (TASK-2197).
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; }, [onDone]);

  useEffect(() => {
    // Re-arm on every (re)run: StrictMode or a providerId change runs cleanup
    // first, and the already-running loop must keep polling.
    stopRef.current = false;
    if (startedRef.current) return () => { stopRef.current = true; };
    startedRef.current = true;
    void (async () => {
      try {
        const start = await providersApi.startDeviceFlow(providerId);
        setUserCode(start.user_code);
        setUrl(start.verification_uri);
        setStatus("pending");
        let interval = Math.max(3, start.interval || 5);
        const deadline = Date.now() + (start.expires_in || 900) * 1000;
        while (!stopRef.current && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, interval * 1000));
          if (stopRef.current) return;
          const poll = await providersApi.pollDeviceFlow(providerId, start.device_code, start.user_code);
          if (poll.status === "authorized") {
            setStatus("done");
            onDoneRef.current?.();
            return;
          }
          if (poll.status === "slow_down") interval += 5;
          else if (poll.status !== "pending") {
            setStatus("error");
            setError(poll.detail || poll.status);
            return;
          }
        }
        if (!stopRef.current) {
          setStatus("error");
          setError("login expired — try again");
        }
      } catch (e) {
        setStatus("error");
        setError(e instanceof Error ? e.message : "device flow failed");
      }
    })();
    return () => {
      stopRef.current = true;
    };
  }, [providerId]);

  return { userCode, url, status, error };
}
