import { failureInWords } from "@/lib/requestError";
import { failureShownByCaller } from "@/lib/backgroundRequest";

const BASE = "/api/chat/proxy/v1/integrations/nextcloud-talk";

export interface TalkBinding {
  bot_id: string;
  room_token: string;
  nextcloud_bot_id: number;
  enabled: boolean;
  has_signing_secret: boolean;
  bootstrap_pending?: boolean;
  secret_storage?: "encrypted" | "legacy" | null;
  state: "verified" | "awaiting_inbound" | "outbound_failing" | "mapped_unverified" | string;
  inbound_verified: boolean;
  outbound_verified: boolean;
  user_id?: string | null;
  actor_id?: string | null;
  identity_mapped?: boolean;
  last_inbound_at?: string | null;
  last_outbound_at?: string | null;
  last_outbound_failed_at?: string | null;
  pending_inbound_at?: string | null;
}
export interface TalkDisconnect {
  disconnected: boolean;
  remote_disabled: boolean;
  remote_status: "disabled" | "failed" | "not_attempted" | "not_applicable";
  remote_message?: string;
  manual_command?: string | null;
}
/** Identity for a room: the Nextcloud user allowed to talk, answered as this BawtHub user. */
export interface TalkIdentity { user_id: string; actor_id: string }
export interface TalkStatus {
  instance_url: string | null;
  account: { id: string; display_name: string } | null;
  account_connected: boolean;
  provisioning: { available: boolean; reason: string | null };
  bindings: TalkBinding[];
  delivery_verified: boolean;
}
export interface TalkBootstrap { bot_id: string; room_token: string; secret: string; commands: string[]; notes: string[] }
export interface TalkRoom { token: string; name: string; can_moderate: boolean }
export interface TalkBot { id: number; name: string; url: string; state: number }

export class TalkError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = "TalkError"; }
}

async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const init: RequestInit = {
    method, cache: "no-store", credentials: "same-origin",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  };
  // The panel shows each failed read, with a way to try again.
  const response = await fetch(`${BASE}${path}`, method === "GET" ? failureShownByCaller(init) : init);
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = payload?.detail;
    if (detail && typeof detail === "object" && typeof detail.code === "string" && typeof detail.message === "string") {
      throw failureInWords(response, new TalkError(detail.code, detail.message));
    }
    // Turned away by the app server, before the setup routes ran.
    if (typeof payload?.code === "string" && typeof payload.error === "string") throw new TalkError(payload.code, payload.error);
    throw failureInWords(response, new TalkError(response.status === 404 ? "backend_not_ready" : "request_failed", response.status === 404
      ? "Nextcloud setup is not active on the backend yet. Your existing rooms have not changed."
      : "The Nextcloud setup request failed. Check backend availability and try again."));
  }
  if (!payload || typeof payload !== "object") throw new TalkError("invalid_response", "The setup server returned an unreadable response.");
  return payload as T;
}

export const nextcloudApi = {
  status: () => request<TalkStatus>("/status"),
  login: (instance_url: string) => request<{ login_url: string; expires_in: number }>("/login", "POST", { instance_url }),
  poll: () => request<{ status: "pending" | "connected" }>("/login/poll", "POST"),
  rooms: () => request<{ rooms: TalkRoom[] }>("/rooms"),
  bots: () => request<{ bots: TalkBot[] }>("/bots"),
  disconnectAccount: () => request("/account", "DELETE"),
  /** The secret goes only in this request body; callers must not keep it after the call. */
  reconnect: (botId: string, body: TalkIdentity & { room_token: string; nextcloud_bot_id: number; secret: string }) =>
    request<{ reconnected: boolean; outbound_verified: boolean }>(`/bindings/${encodeURIComponent(botId)}/reconnect`, "POST", body),
  /** The only response that carries a generated secret; show it once and drop it when the panel moves on. */
  bootstrap: (botId: string, body: TalkIdentity & { room_token: string; webhook_url: string; bot_name: string }) =>
    request<TalkBootstrap>(`/bindings/${encodeURIComponent(botId)}/bootstrap`, "POST", body),
  completeBootstrap: (botId: string, nextcloud_bot_id: number) =>
    request<{ reconnected: boolean; outbound_verified: boolean }>(`/bindings/${encodeURIComponent(botId)}/bootstrap/complete`, "POST", { nextcloud_bot_id }),
  disconnectBinding: (botId: string) => request<TalkDisconnect>(`/bindings/${encodeURIComponent(botId)}`, "DELETE"),
};

/** Account authorization must never appear as verified message delivery. */
export function talkConnectionLabel(status: Pick<TalkStatus, "account_connected" | "delivery_verified">): string {
  if (status.delivery_verified) return "Messaging verified";
  return status.account_connected ? "Account authorized · messaging not verified" : "Not connected";
}

/** Per-room delivery health in plain words; outbound success alone is never "working". */
export function talkBindingHealth(b: TalkBinding): { label: string; tone: "ok" | "warn" | "bad" } {
  if (b.identity_mapped === false) return { label: "Reconnect to choose who may talk here", tone: "warn" };
  switch (b.state) {
    case "verified": return { label: "Messages verified both ways", tone: "ok" };
    case "awaiting_inbound": return { label: "Replies work · send a message in the room to confirm incoming", tone: "warn" };
    case "outbound_failing": return { label: "Replies are failing · reconnect the room", tone: "bad" };
    default: return { label: "Messaging not verified", tone: "warn" };
  }
}

/** Disconnect outcome: local routing always stops; the remote bot-disable is reported as it happened. */
export function talkDisconnectNotice(r: TalkDisconnect): { text: string; complete: boolean } {
  if (r.remote_disabled) return { text: "Room disconnected. The bot was removed from the room; your room and history remain.", complete: true };
  if (r.remote_status === "not_applicable") return { text: "Local mapping removed. Your Nextcloud room and history remain unchanged.", complete: true };
  const manual = r.manual_command ? ` To remove it from the room, run: ${r.manual_command}` : "";
  return { text: `BawtHub stopped answering this room, but the bot is still enabled in Nextcloud. ${r.remote_message ?? ""}${manual}`.trim(), complete: false };
}
