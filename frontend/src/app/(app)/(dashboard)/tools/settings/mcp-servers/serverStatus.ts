/** What an MCP server card shows: Ready only when its tools will actually work. */
export type ServerStatusInput = {
  auth_kind: "oauth" | "bearer" | "none"; enabled: boolean; connected: boolean; needs_reauth?: boolean;
};

export type ServerStatus = {
  label: "Off" | "Sign in again" | "Ready" | "Needs sign-in";
  tone: string;
  /** Show the sign-in button, and its label. */
  signIn: "Sign in" | "Sign in again" | null;
  /** Calls can succeed, so Test is allowed. */
  usable: boolean;
};

const AMBER = "bg-amber-500/15 text-amber-300";

export function serverStatus(server: ServerStatusInput): ServerStatus {
  const oauth = server.auth_kind === "oauth";
  const reauth = oauth && server.connected && !!server.needs_reauth;
  const signIn = !oauth ? null : reauth ? "Sign in again" : server.connected ? null : "Sign in";
  const usable = server.connected && !reauth;
  if (!server.enabled) return { label: "Off", tone: "bg-white/10 text-white/60", signIn, usable };
  if (reauth) return { label: "Sign in again", tone: AMBER, signIn, usable };
  if (server.connected) return { label: "Ready", tone: "bg-emerald-500/15 text-emerald-300", signIn, usable };
  return { label: "Needs sign-in", tone: AMBER, signIn, usable };
}
