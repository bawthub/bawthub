import { useEffect } from "react";
import { GateLoadingScreen } from "./SignInScreens";

/**
 * TASK-3949: where the desktop or phone app's browser sign-in waits for someone
 * to sign in. SignInGate shows the sign-in screen first; once it lets this page
 * mount, go back to the server's confirm step (server/routes/shellHandoff.ts).
 */
export function confirmStep(app: string): string {
  const value = encodeURIComponent(app);
  // The desktop app's value ends in its port; a phone app's doesn't.
  return /\.\d+$/.test(app) ? `/api/shell/handoff/desktop?app=${value}` : `/api/shell/handoff/start?challenge=${value}`;
}

export default function DesktopSignInPage() {
  useEffect(() => {
    window.location.replace(confirmStep(new URLSearchParams(window.location.search).get("app") ?? ""));
  }, []);
  return <GateLoadingScreen />;
}
