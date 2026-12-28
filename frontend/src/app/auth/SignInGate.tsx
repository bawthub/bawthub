import { useCallback, useEffect, useState, type ReactNode } from "react";
import { onUserRequired } from "@/lib/selectedUser";
import { useQueryClient } from "@tanstack/react-query";
import { forgetSignedInData, resolveSignInState, type SignInState } from "@/lib/auth/signInState";
import { allowAutoSignIn, showSignInScreen } from "@/lib/auth/autoSignIn";
import { AuthScreen, GateLoadingScreen, OwnerSetupForm, SignInForm } from "./SignInScreens";
import { RecoverySurface } from "@/lib/RecoverySurface";
import { useVoiceCallControls } from "../voiceCallControls";

/**
 * SignInGate (TASK-1467 slice 2b) sits outside UserGate. With BawtHub sign-in
 * sessions off it passes straight through and UserGate keeps the legacy
 * identity. With sessions on, nothing mounts until this browser is signed in:
 * first-run owner setup when no owner exists yet, else the sign-in screen.
 * A signed-in session then reaches UserGate, which adopts its user from
 * /api/chat/auth. A "user required" 401 later (session ended) checks again.
 */

type GateState = { phase: "checking" } | { phase: "error"; message: string } | { phase: "resolved"; state: SignInState };

async function load(): Promise<GateState> {
  try {
    const state = await resolveSignInState();
    if (state.kind === "signed-in") allowAutoSignIn();
    return { phase: "resolved", state };
  } catch (err) {
    return { phase: "error", message: err instanceof Error ? err.message : "Couldn't check sign-in" };
  }
}

export default function SignInGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [gate, setGate] = useState<GateState>({ phase: "checking" });

  // TASK-4587: the session ended during a call in this window, which ends with the app.
  const [callCut, setCallCut] = useState(false);
  const settle = useCallback((next: GateState) => {
    if (next.phase === "resolved" && next.state.kind === "signed-in") setCallCut(false);
    setGate(next);
  }, []);

  // Only sessions-on paths re-check, and the account may change across one:
  // unmount the app and forget its cached data before resolving again.
  const recheck = useCallback(() => {
    setGate({ phase: "checking" });
    forgetSignedInData(queryClient);
    void load().then(settle);
  }, [queryClient, settle]);

  const sessionEnded = useCallback(() => {
    if (useVoiceCallControls.getState().localControls?.inCall) {
      setCallCut(true);
      // Going straight to a provider would leave before the reason is read.
      showSignInScreen();
    }
    recheck();
  }, [recheck]);

  useEffect(() => {
    let active = true;
    void load().then((next) => {
      if (active) setGate(next);
    });
    return () => {
      active = false;
    };
  }, []);

  // Preserve the existing restart recovery. No page reload is scheduled.
  const unavailable = gate.phase === "error" || (gate.phase === "resolved" && gate.state.kind === "unavailable");
  const [retryCount, setRetryCount] = useState(0);
  useEffect(() => {
    if (!unavailable) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void load().then((next) => {
        if (!active) return;
        settle(next);
        const stillDown = next.phase === "error" || (next.phase === "resolved" && next.state.kind === "unavailable");
        setRetryCount((n) => (stillDown ? n + 1 : 0));
      });
    }, Math.min(2_000 * 2 ** retryCount, 30_000));
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [unavailable, retryCount, settle]);

  // Only a sessions-on load re-checks: legacy 401s stay UserGate's business.
  const sessionsOn = gate.phase === "resolved" && gate.state.kind !== "legacy";
  useEffect(() => (sessionsOn ? onUserRequired(sessionEnded) : undefined), [sessionsOn, sessionEnded]);

  if (gate.phase === "resolved" && (gate.state.kind === "legacy" || gate.state.kind === "signed-in")) {
    return <>{children}</>;
  }

  if (gate.phase === "checking") return <GateLoadingScreen />;

  if (gate.phase === "error" || gate.state.kind === "unavailable") {
    return <RecoverySurface phase="signin" failed error={gate.phase === "error" ? gate.message : "Sign-in unavailable"} retry={recheck} />;
  }

  if (gate.state.kind === "setup") {
    return (
      <AuthScreen title="Set up BawtHub" description="Create the owner account. You can add passkeys after you sign in.">
        <OwnerSetupForm onDone={recheck} />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen title="Sign in to BawtHub" description={callCut ? "Your call ended because you were signed out." : undefined}>
      <SignInForm onDone={recheck} />
    </AuthScreen>
  );
}
