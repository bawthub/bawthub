/** Host statuses a passing login test leaves behind (TASK-2520). */
export const LOGIN_OK = new Set(["verified", "key_present"]);

/** Plain next-step sentences for the closed SSH failure reasons (TASK-2520). */
const REASON_TEXT: Record<string, string> = {
  host_key_mismatch: "The host's key changed since you trusted it. Re-trust it only if you expect that, for example after reinstalling the host.",
  key_refused: "The host refused the bot's key. Authorize the key for this login user, then test the login again.",
  old_key_in_use: "This computer still uses the bots' previous key, and that key works. Choose Update key to switch it to the new one.",
  new_key_login_failed: "The new key was added, but signing in with it failed, so the bots keep using the previous key. Choose Update key to try again.",
  dns_failed: "The host name could not be found. Check the address for typos.",
  connection_refused: "The host refused the connection. Check that the SSH server is running and the port is correct.",
  unreachable: "The host could not be reached. Check that it is on, on this network, and that the address and port are correct.",
  timeout: "The host did not answer in time. Check that it is on and reachable, then try again.",
  no_acknowledgement: "The host did not confirm the change. Test the login to see whether it took effect.",
  ssh_failed: "The SSH connection failed. The details below say why.",
};
const REASON = new RegExp(`\\b(${Object.keys(REASON_TEXT).join("|")})\\b`);
const REACHABILITY = new Set(["dns_failed", "connection_refused", "unreachable", "timeout"]);

/** The last check said the bots sign in with their previous key (TASK-5097). */
export const needsNewKey = (error: unknown) =>
  typeof error === "string" && /\b(old_key_in_use|new_key_login_failed)\b/.test(error);

/** The key that last worked on this host is not the bots' current one. */
export const lastUsedOldKey = (loginKey: string | null | undefined, botKey: string | null | undefined) =>
  !!loginKey && !!botKey && loginKey !== botKey;

export type HostCheckAccess = "verified" | "sign-in" | "legacy" | "unavailable";

/** /api/chat/auth only supplies entity_id for a verified session or trusted proxy. */
export function hostCheckAccess(probe: { sign_in?: unknown; entity_id?: unknown } | null): HostCheckAccess {
  if (!probe) return "unavailable";
  if (probe.sign_in === "none") return "sign-in";
  if (probe.sign_in !== "user" && probe.sign_in !== "off" && probe.sign_in !== "enroll") return "unavailable";
  if (typeof probe.entity_id === "string" && probe.entity_id.trim()) return "verified";
  // "user" without an identity is inconsistent; reloading wouldn't open SignInGate's form.
  return probe.sign_in === "user" ? "unavailable" : "legacy";
}

/** Revoke reads the same reasons differently: a refused key is not a request to authorize it. */
const REMOVE_TEXT: Record<string, string> = {
  key_refused: "The host refused the bot's key, so removal could not be confirmed. Check the host's authorized_keys for the bot key.",
};

/** A user-facing message for a failed host operation: the next step first, the raw error kept as detail. */
export function describeFailure(state: string | null, error: string, op: string | null = null) {
  const detail = `${state || "failed"}: ${error}`;
  const code = REASON.exec(error)?.[1];
  const text = code ? (op === "remove" && REMOVE_TEXT[code]) || REASON_TEXT[code] : undefined;
  const category = code && REACHABILITY.has(code) ? "Reachability"
    : code === "host_key_mismatch" || op === "scan" ? "Host key"
    : (code === "key_refused" || needsNewKey(code)) && op !== "remove" ? "SSH login"
    : "Operation";
  return { category, message: text ?? "The last check failed. The details below say why.", detail };
}
