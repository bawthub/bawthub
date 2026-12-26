import { useEffect, useState } from "react";
import { getAgentRuntime, getSignInPosture, getVoiceStatus, type AgentRuntime, type SignInPosture, type VoiceStatus } from "./api";

/** Re-check a not-ready agent runtime (each check can itself take ~5s). */
const RUNTIME_POLL_MS = 10000;

/** What the installer set up: sign-in, voice, and whether the agent bridge answers. */
export function useInstallStatus(pastConnect: boolean) {
  // undefined while loading; null when the server can't report it.
  const [posture, setPosture] = useState<SignInPosture | null | undefined>(undefined);
  const [voice, setVoice] = useState<VoiceStatus | null>(null);
  const [runtime, setRuntime] = useState<AgentRuntime | null>(null);

  // Sign-in and the address are installer settings; read them once.
  useEffect(() => {
    let active = true;
    void getSignInPosture().then((next) => {
      if (active) setPosture(next);
    });
    return () => { active = false; };
  }, []);

  // Voice is an install-time choice too.
  useEffect(() => {
    let active = true;
    void getVoiceStatus().then((next) => {
      if (active) setVoice(next);
    });
    return () => { active = false; };
  }, []);

  // The agent bridge must answer before an agent can be created. Check from
  // the first-agent step on; keep re-checking only while it isn't ready.
  const runtimeReady = runtime?.ready === true;
  useEffect(() => {
    if (!pastConnect || runtimeReady) return;
    let active = true;
    const check = () => {
      void getAgentRuntime().then((next) => {
        if (active) setRuntime(next);
      });
    };
    check();
    const timer = window.setInterval(check, RUNTIME_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [pastConnect, runtimeReady]);

  /** The bridge went away after the last check: re-arm the runtime gate. */
  const recheckRuntime = () => setRuntime(null);

  return { posture, voice, runtime, runtimeReady, recheckRuntime };
}

export type InstallStatus = ReturnType<typeof useInstallStatus>;
