import { failureInWords } from "@/lib/requestError";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { rememberPendingConnect } from "./integrationPages";

export interface IntegrationDescriptor {
  id: string;
  label: string;
  description: string;
  requirements: string;
  setup_url: string;
  scopes: string[];
  admin_scopes: string[];
  limitations: string;
  /** Google Cloud steps before the first sign-in, for browser-OAuth integrations other than Keep. */
  setup_steps?: string[];
  reauthorization_required: boolean;
  has_unverified_credentials: boolean;
  configured: boolean;
  auth_method: string;
  workspace?: { configured: boolean; client_id?: string; client_email?: string; project_id?: string; subject?: string; workspace_domain?: string };
  workspace_admin_scopes?: string[];
  /** Auth methods this integration offers when more than one (e.g. Tasks: browser OAuth or Workspace delegation). */
  auth_methods?: string[];
  /** Other integrations whose saved Workspace key this one can reuse server-side. */
  workspace_sources?: string[];
  client: { client_id: string; redirect_uri: string; has_client_secret: boolean };
  connection: { connected: boolean; account: string | null; status: string; connected_at: string | null; auth_method?: string | null;
    /** What was saved beside the secrets. `link_error`: the calendar link stopped working. */
    meta?: Record<string, unknown> };
  /** Credential-entry integrations (auth_method "credentials"). Secrets report only `set`, never a value. */
  fields?: CredentialField[];
  requires_one_of?: string[];
  /** A saved connection exists that this form didn't create; it can't be edited or removed here. */
  managed_elsewhere?: boolean;
}

export type CredentialField =
  | { name: string; label: string; kind: "secret"; required: boolean; placeholder: string; set: boolean }
  | { name: string; label: string; kind: "url" | "text"; required: boolean; placeholder: string; value: string };

/** A media player bots could announce on. */
export type Speaker = { entity_id: string; name: string; available: boolean };
export interface SpeakerList {
  /** The Home Assistant these belong to; sent back when saving. */
  home: string;
  speakers: Speaker[];
  /** Entity IDs saved as allowed; empty means announcements are off. */
  allowed: string[];
  /** Why Home Assistant couldn't be asked, as an INTEGRATION_ERRORS code. */
  error: string | null;
  /** Why announcements can't play on this install, in words. */
  problem: string | null;
}

const BASE = "/api/chat/proxy/v1/integrations";
export const CALLBACK_BASE = BASE;
export const INTEGRATION_ERRORS: Record<string, string> = {
  workspace_not_configured: "Save a Workspace service-account key and target user first.",
  keep_not_connected: "Verify the Workspace Keep connection before browsing notes.",
  keep_invalid_response: "Google Keep returned an unexpected notes response. No notes were imported.",
  keep_too_many_pages: "Too many Keep note pages to preview safely. No notes were imported.",
  workspace_required: "Service-account delegation requires a managed Workspace account, not a personal Gmail account.",
  workspace_source_unavailable: "That saved key is no longer available. Paste a service-account key instead.",
  workspace_not_supported: "This integration doesn't support Workspace delegation.",
  invalid_workspace_user: "Enter the Workspace user's full email address.",
  invalid_service_account_key: "Use the original Google service-account JSON key with a valid RSA private key. OAuth client JSON is not a service-account key.",
  workspace_delegation_denied: "Google rejected delegation. Authorize this service account's numeric client ID for the exact scope in the setup guide, in Workspace Admin → API controls → Manage domain-wide delegation.",
  workspace_assertion_rejected: "Google rejected the signed delegation request. Check that the key is active and the target Workspace user exists and is enabled; server clock accuracy also matters.",
  workspace_scope_denied: "Google rejected the delegated scope. Verify the exact scope from the setup guide is granted to this service account.",
  workspace_token_failed: "Google could not issue a delegated token. No new connection was saved.",
  client_not_configured: "Configure the Google OAuth client first.",
  invalid_client_id: "Enter a Google web OAuth client ID ending in .apps.googleusercontent.com.",
  missing_client_secret: "A Google OAuth client secret is required.",
  invalid_redirect_uri: "Use the HTTPS callback URL shown below, without query parameters.",
  callback_origin_mismatch: "The configured callback belongs to another BawtHub site. Open that site or update the callback and its Google registration.",
  connection_in_progress: "Another Google sign-in is finishing. Try again in a moment.",
  invalid_state: "This connection attempt expired, was replaced, or belongs to another browser. Start again.",
  authorization_denied: "Google authorization was cancelled or denied. No connection was changed.",
  google_scope_not_authorized: "Google rejected the Keep scope. In Workspace Admin → Security → Access and data control → API controls → Manage domain-wide delegation, authorize this integration's client ID with the exact scopes shown below. Configured apps is not enough.",
  token_exchange_failed: "Google could not exchange the authorization code. Check the OAuth client and registered callback URL, then reconnect.",
  missing_keep_scope: "Google did not grant read/write Keep access. Authorize https://www.googleapis.com/auth/keep for this OAuth client in Workspace domain-wide delegation, then reconnect.",
  offline_access_required: "Google verified Keep access but did not provide a refresh token for this account. Offline authorization is still incomplete. No new connection was saved. Do not revoke a shared Google app grant or recreate the OAuth client; the integration needs offline-grant recovery.",
  account_verification_failed: "The Google account could not be verified. No connection was saved.",
  missing_youtube_scope: "Google didn't grant YouTube access. Reconnect and allow every permission Google asks for.",
  youtube_no_channel: "That Google account has no YouTube channel. Reconnect and pick the account or brand account that owns the channel.",
  youtube_api_disabled: "YouTube Data API v3 isn't enabled in this OAuth client's Cloud project. Enable it (and YouTube Analytics API), wait a minute, then reconnect.",
  youtube_access_denied: "YouTube refused access for this account. Reconnect with the account that owns the channel.",
  youtube_token_rejected: "YouTube rejected the sign-in. Reconnect.",
  youtube_quota_exceeded: "The YouTube API quota for today is used up. It resets at midnight Pacific time.",
  youtube_verification_failed: "YouTube couldn't be checked just now. Try reconnecting in a moment.",
  missing_gmail_scope: "Google didn't grant mail access. Reconnect and allow every permission Google asks for.",
  gmail_api_disabled: "The Gmail API isn't enabled in this OAuth client's Cloud project. Enable it, wait a minute, then reconnect.",
  gmail_access_denied: "Gmail refused access for this account. Reconnect with the mailbox's own Google account.",
  gmail_token_rejected: "Gmail rejected the sign-in. Reconnect.",
  gmail_verification_failed: "Gmail couldn't be checked just now. Try reconnecting in a moment.",
  keep_api_disabled: "Google reports that the Keep API is disabled or has never been used in this OAuth client's Cloud project. Enable Google Keep API in that project, allow activation to propagate, then reconnect.",
  keep_scope_insufficient: "Google reports insufficient Keep token permissions. Check that this exact client is authorized for https://www.googleapis.com/auth/keep in Workspace domain-wide delegation, then reconnect.",
  keep_organization_policy_denied: "Google reports an organization security policy blocking Keep API access. Your Workspace/Cloud administrator must review that policy; recreating the OAuth client will not resolve it.",
  keep_account_unavailable: "Google reports that Keep API access is unavailable or not enabled for this user. Verify the user's Keep service and Workspace API entitlement; successful Google login does not establish API eligibility.",
  keep_token_rejected: "The Keep API rejected the access token (HTTP 401). No new connection was saved.",
  keep_rate_limited: "Google's Keep API rate limit was reached. No new connection was saved; wait before reconnecting.",
  keep_access_denied: "Google returned Keep API HTTP 403 without a recognized specific cause. Login and the requested scope passed, but Workspace edition eligibility or another access restriction may still block the API. No new connection was saved; do not recreate credentials based on this error alone.",
  keep_verification_failed: "Keep access could not be verified. No connection was saved; try connecting again.",
  google_unavailable: "Google could not be reached or returned an invalid response. Try again.",
  invalid_keep_note: "That note ID isn't valid.",
  keep_note_not_found: "That note no longer exists in Keep. It may have been deleted elsewhere.",
  keep_request_rejected: "Google rejected the request. Check the note contents and try again.",
  keep_title_too_long: "Titles must be under 1,000 characters.",
  keep_text_too_long: "Note text must be under 20,000 characters.",
  keep_item_too_long: "Checklist items must be under 1,000 characters.",
  keep_too_many_items: "Checklists can hold at most 999 items.",
  keep_empty_item: "Remove or fill in empty checklist items.",
  keep_empty_note: "Add a title or some content first.",
  keep_invalid_content: "A note is either text or a checklist.",
  keep_nesting_too_deep: "Keep allows only one level of indented items.",
  keep_note_trashed: "Trashed notes can't be edited.",
  invalid_collaborator_email: "Enter valid email addresses for collaborators.",
  invalid_permission: "That collaborator can't be removed.",
  invalid_mime_type: "That attachment format isn't available.",
  missing_required_field: "Fill in every required field. Nothing was saved.",
  invalid_url: "Use a full http:// or https:// URL without a username or password in it.",
  secret_reentry_required: "Changing the address clears the saved keys and tokens. Enter them again for the new address. Nothing was saved.",
  invalid_region: "Use a region name only, like eastus: letters, numbers and dashes. Nothing was saved.",
  // Operator bearer refusals (server/middleware/routeGuard.ts).
  sign_in_required: "Choose or sign in as a user to change integrations. Nothing was saved.",
  admin_required: "Only an admin can change integrations. Nothing was saved.",
  operator_required: "Integration changes must be made by a person in BawtHub. Nothing was saved.",
  service_token_unconfigured: "BawtHub has no service token configured, so integrations can't be changed. Nothing was saved.",
  service_token_invalid: "BawtHub's service token is unusable, so integrations can't be changed. Nothing was saved.",
  ha_not_connected: "Home Assistant isn't connected. Save its URL and token first.",
  ha_token_rejected: "Home Assistant refused the saved token. Enter a new long-lived access token and save.",
  ha_unreachable: "Home Assistant didn't answer at the saved URL. Check that it's running and the URL is right.",
  ha_changed: "The Home Assistant connection changed since these speakers were listed. Reload the page and choose again. Nothing was saved.",
  unknown_speaker: "One of those speakers is no longer in Home Assistant or can't play announcements. Reload the page and choose again. Nothing was saved.",
  invalid_field: "That field isn't part of this integration. Nothing was saved.",
  field_too_long: "One of the values is too long. Nothing was saved.",
  storage_unavailable: "The settings database is unavailable. Nothing was saved; try again shortly.",
  managed_elsewhere: "This connection was set up another way and can't be changed here. Nothing was saved.",
  conflict: "The settings changed while saving. Nothing was saved; reload and try again.",
  keep_attachment_too_large: "That attachment is too large to download here.",
  // Proxy origin guard (server/middleware/integrationProxy.ts ORIGIN_ERRORS).
  same_origin_required: "Integration changes must come from this BawtHub page. Reload it and try again.",
  https_required: "Connecting an account needs HTTPS: browsers refuse its sign-in cookie over plain HTTP. Open BawtHub over HTTPS and try again.",
};

/** `sentence` is the server's own, for a code this list has no better words for. */
export function integrationError(code: string, sentence?: string): string {
  return INTEGRATION_ERRORS[code] || sentence || "BawtHub didn't get an answer. Try again in a moment.";
}

async function request(path = "", method = "GET", body?: unknown, init: RequestInit = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...init, method, cache: "no-store",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const json = await response.json().catch(() => ({}));
  // The app server's own refusals name their code in `code`; llm-bawt's in `detail`.
  if (!response.ok) throw failureInWords(response, new Error(json.code ? integrationError(json.code, json.error) : integrationError(json.detail)));
  return json;
}

export interface KeepItem { text: string; checked: boolean; children: KeepItem[] }
export interface KeepCollaborator { name: string; role: string; email: string; kind: "user" | "group" | "family"; deleted: boolean }
export interface KeepNote {
  name: string; id: string; title: string; type: "list" | "text"; text: string; items: KeepItem[];
  item_count: number; unchecked_count: number; create_time: string | null; update_time: string | null;
  trash_time: string | null; trashed: boolean; attachments: Array<{ id: string; mime_types: string[] }>;
  collaborators: KeepCollaborator[];
}
export interface KeepDraft { title: string; text?: string; items?: KeepItem[]; collaborators?: string[] }
export interface KeepWriteResult { note: KeepNote; warning?: string; error?: string; original_deleted?: boolean }

const keepPath = (id: string, rest = "") => `/${encodeURIComponent(id)}/keep/notes${rest}`;

export const keepApi = {
  list: async (id: string, trashed = false): Promise<KeepNote[]> => (await request(keepPath(id, trashed ? "?trashed=true" : ""), "GET", undefined, failureShownByCaller())).notes,
  create: (id: string, draft: KeepDraft): Promise<KeepWriteResult> => request(keepPath(id), "POST", draft),
  replace: (id: string, noteId: string, draft: KeepDraft): Promise<KeepWriteResult> =>
    request(keepPath(id, `/${encodeURIComponent(noteId)}/replace`), "POST", draft),
  remove: (id: string, noteId: string) => request(keepPath(id, `/${encodeURIComponent(noteId)}`), "DELETE"),
  share: (id: string, noteId: string, emails: string[]): Promise<KeepWriteResult> =>
    request(keepPath(id, `/${encodeURIComponent(noteId)}/permissions`), "POST", { emails }),
  unshare: (id: string, noteId: string, names: string[]): Promise<KeepWriteResult> =>
    request(keepPath(id, `/${encodeURIComponent(noteId)}/permissions/remove`), "POST", { names }),
  attachmentUrl: (id: string, noteId: string, attachmentId: string, mime: string) =>
    `${BASE}${keepPath(id, `/${encodeURIComponent(noteId)}/attachments/${encodeURIComponent(attachmentId)}`)}?mime_type=${encodeURIComponent(mime)}`,
};

export const integrationsApi = {
  list: async (): Promise<IntegrationDescriptor[]> => (await request("", "GET", undefined, failureShownByCaller())).integrations,
  configure: (id: string, body: { client_id: string; client_secret?: string; redirect_uri: string }) =>
    request(`/${encodeURIComponent(id)}/client`, "PUT", body),
  /** Starts OAuth; the callback names no integration, so remember which one this tab started. */
  connect: async (id: string, returnTo: string): Promise<{ authorization_url: string }> => {
    const result = await request(`/${encodeURIComponent(id)}/connect`, "POST", { return_to: returnTo });
    rememberPendingConnect(id);
    return result;
  },
  configureWorkspace: (id: string, body: { subject: string } & ({ service_account_json: string } | { copy_from: string })) =>
    request(`/${encodeURIComponent(id)}/workspace`, "PUT", body),
  verifyWorkspace: (id: string) => request(`/${encodeURIComponent(id)}/workspace/verify`, "POST"),
  configureCredentials: (id: string, values: Record<string, string>): Promise<IntegrationDescriptor> =>
    request(`/${encodeURIComponent(id)}/credentials`, "PUT", { values }),
  /** Signs in to the mailbox first; a refusal saves nothing, so a working one stays connected. */
  connectEmail: (values: Record<string, string>): Promise<IntegrationDescriptor> =>
    request("/email/credentials?check=true", "PUT", { values }),
  speakers: (): Promise<SpeakerList> => request("/home-assistant/speakers"),
  saveSpeakers: (targets: string[], home: string): Promise<SpeakerList> => request("/home-assistant/speakers", "PUT", { targets, home }),
  disconnect: (id: string) => request(`/${encodeURIComponent(id)}`, "DELETE"),
};

/** A Test button's answer: whether the connection works, in words. */
export type ConnectionTestResult = { ok: boolean; message: string };

type MoshiTest = { ok: boolean; remote: boolean; endpoint: string | null; detail: string | null };

/** Words for the voice backend's Moshi check. Exported for tests. */
export function describeMoshiTest(r: MoshiTest): ConnectionTestResult {
  const where = r.remote ? (r.endpoint ?? "the saved server") : "this install's own Moshi server";
  if (r.ok) return { ok: true, message: `Working: Moshi voices use ${where}.` };
  return { ok: false, message: `Not working: ${where}. ${r.detail ?? ""}`.trim() };
}

/** Per-integration Test checks, keyed by integration id. */
export const integrationTests: Partial<Record<string, () => Promise<ConnectionTestResult>>> = {
  // Signs in to the saved mailbox's servers; reads and sends nothing.
  email: () => request("/email/test", "POST") as Promise<ConnectionTestResult>,
  // Reads today's events through the saved link.
  calendar: () => request("/calendar/test", "POST") as Promise<ConnectionTestResult>,
  moshi: async () => {
    const response = await fetch("/api/v1/tts/moshi/test", { cache: "no-store" });
    if (!response.ok) throw failureInWords(response, new Error(`The voice service didn't answer (HTTP ${response.status}).`));
    return describeMoshiTest(await response.json() as MoshiTest);
  },
};
