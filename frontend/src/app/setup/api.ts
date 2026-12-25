import { backgroundRequest } from "@/lib/backgroundRequest";
import { isNewBotSlug, NEW_BOT_SLUG_RULE } from "@/lib/botSlug";
import type { ModelAccessPath, ModelEndpoint } from "../tools/api-types";

export interface TenantSeedReport {
  [section: string]: unknown;
}

/** Defaults the first-agent step starts from (`GET /v1/setup/first-bot`). */
export interface FirstBotDefaults {
  default_system_prompt: string;
  supports_orientation?: boolean;
  bot_type: string;
  agent_backend: string;
}

/** The tenant's single bridge; the admin access-path list is filtered to what it can run. */
export const TENANT_AGENT_BACKEND = "claude-code";

/** One credential (subscription or API key) and the access paths it unlocks. */
export interface ProviderRoute {
  providerId: string;
  label: string;
  state: string;
  detail: string | null;
  connected: boolean;
  accessPaths: string[];
}

export interface AgentRuntime {
  ready: boolean;
  backend: string;
  instance: string | null;
  detail: string | null;
}

/** "unknown": the voice check failed transiently (e.g. 502 during a restart). */
export type VoiceMode = "pocket" | "external" | "off" | "unknown";

export interface VoiceStatus {
  mode: VoiceMode;
  /** Voice backend answered but its default provider isn't healthy yet. */
  degraded: boolean;
  /** Microphone transcription answered the voice health check; null when unknown. */
  microphone?: boolean | null;
  /** A Moshi server (this host's GPU or one on the LAN) is installed: "ready",
   * "starting" while it isn't healthy yet, absent when there is none. */
  moshi?: "ready" | "starting";
}

export interface FirstBotInput {
  /** Model endpoint picked with the admin model-routing cascade. */
  endpointId: number | null;
  slug: string;
  name: string;
  description?: string;
  systemPrompt: string;
  avatar?: string;
  color?: string;
  guideMe?: boolean;
  /** Legacy wizard metadata; the installer decides real network access. */
  exposure?: "private" | "public";
  domains?: string[];
  voiceEnabled: boolean;
}

export interface FirstBotResult {
  ok: true;
  bot: Record<string, unknown>;
  runtime?: AgentRuntime;
  preferences: Record<string, unknown>;
}

/** Tenant settings the wizard records alongside the first bot. */
export type TenantPreferencesInput = Pick<FirstBotInput, "exposure" | "domains" | "voiceEnabled">;

/** A setup route answered with a non-2xx status. */
export class SetupRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "SetupRequestError";
    this.status = status;
  }
}

export interface InitialAdminInput {
  entityId: string;
  displayName: string;
  email?: string;
}

async function responsePayload(response: Response): Promise<Record<string, unknown>> {
  return (await response.json().catch(() => ({}))) as Record<string, unknown>;
}

function detailOf(payload: Record<string, unknown>, fallback: string): string {
  return typeof payload.detail === "string" ? payload.detail : fallback;
}

export async function getFirstBotDefaults(fetcher: typeof fetch = fetch): Promise<FirstBotDefaults> {
  const response = await fetcher("/api/chat/proxy/v1/setup/first-bot", { cache: "no-store" });
  const payload = await responsePayload(response);
  if (!response.ok) throw new Error(detailOf(payload, `First-agent defaults failed (${response.status})`));
  return payload as unknown as FirstBotDefaults;
}

/**
 * Group the admin access-path list by the credential that owns each path.
 * Paths with no credential (local engines) aren't provider accounts.
 */
export function providerRoutes(paths: readonly ModelAccessPath[]): ProviderRoute[] {
  const routes = new Map<string, ProviderRoute>();
  for (const path of paths) {
    const connection = path.connection;
    if (!connection) continue;
    const route = routes.get(connection.provider_id);
    if (route) {
      route.accessPaths.push(path.key);
      continue;
    }
    routes.set(connection.provider_id, {
      providerId: connection.provider_id,
      label: connection.label,
      state: connection.state,
      detail: connection.detail,
      connected: connection.connected,
      accessPaths: [path.key],
    });
  }
  return [...routes.values()];
}

export interface AddedEndpointSelection {
  harness: string;
  endpointId: number;
  modelKey: string;
}

export type AddedEndpointResult =
  | { kind: "selected"; selection: AddedEndpointSelection }
  | { kind: "refused"; reason: string | null }
  | { kind: "unavailable" };

/**
 * Select the exact endpoint the Add model dialog just created, from the
 * runtime's endpoint list (`GET /v1/models/catalog/endpoints?agent_backend=`).
 * A model can have several routes (API key and subscription, say), so this
 * matches the created id rather than the first endpoint listed for the model.
 * The list row, not the raw PUT row, supplies the model key and the harness
 * the server stamped for this runtime. A route the server marks ineligible is
 * refused with its reason; one missing from the list can't run here at all.
 */
export function selectAddedEndpoint(
  endpointId: number,
  endpoints: ReadonlyArray<Pick<ModelEndpoint, "id" | "model_key" | "harness" | "eligibility">>,
  fallbackHarness: string,
): AddedEndpointResult {
  const row = endpoints.find((endpoint) => endpoint.id === endpointId);
  if (!row) return { kind: "unavailable" };
  if (row.eligibility?.eligible === false) return { kind: "refused", reason: row.eligibility.reason };
  return {
    kind: "selected",
    selection: { harness: row.harness ?? fallbackHarness, endpointId: row.id, modelKey: row.model_key },
  };
}

/** Is the agent bridge answering? The route always answers 200 with a verdict. */
export async function getAgentRuntime(fetcher: typeof fetch = fetch): Promise<AgentRuntime> {
  const response = await fetcher("/api/chat/proxy/v1/setup/agent-runtime", { cache: "no-store" });
  const payload = await responsePayload(response);
  if (!response.ok || typeof payload.ready !== "boolean") {
    return {
      ready: false,
      backend: typeof payload.backend === "string" ? payload.backend : TENANT_AGENT_BACKEND,
      instance: null,
      detail: detailOf(payload, `Agent runtime check failed (${response.status})`),
    };
  }
  return payload as unknown as AgentRuntime;
}

/** How sign-in works on this install, as the running server enforces it. */
export interface SignInPosture {
  /** "on": everyone signs in; "off": no sign-in (trusted network). */
  sessionMode: "off" | "enroll" | "on";
  signInOrigin: string | null;
  passkeyDomain: string | null;
  passwordEnabled: boolean;
}

/**
 * The installer sets the sign-in mode and address; this only reads them back.
 * null when this server can't report them (older release or a failed request).
 */
export async function getSignInPosture(fetcher: typeof fetch = fetch): Promise<SignInPosture | null> {
  try {
    const response = await fetcher("/api/auth/sign-in-security", { cache: "no-store" });
    if (!response.ok) return null;
    const payload = await responsePayload(response);
    const mode = payload.sessionMode;
    if (mode !== "off" && mode !== "enroll" && mode !== "on") return null;
    const passkey = payload.passkey as { domain?: unknown } | null | undefined;
    return {
      sessionMode: mode,
      signInOrigin: typeof payload.signInOrigin === "string" ? payload.signInOrigin : null,
      passkeyDomain: typeof passkey?.domain === "string" ? passkey.domain : null,
      passwordEnabled: payload.passwordEnabled === true,
    };
  } catch {
    return null;
  }
}

/**
 * Voice is chosen by the installer (tenant.env VOICE=pocket|external|off), not
 * here. Report what is actually running. Only a definite "no voice backend"
 * (404, or the proxy's "not configured") means off; any other failure is
 * "unknown" so a restart blip doesn't record the tenant as installed without voice.
 */
export async function getVoiceStatus(fetcher: typeof fetch = fetch): Promise<VoiceStatus> {
  try {
    // Setup shows the verdict itself, so a refusal here must not also toast (TASK-3770).
    const response = await fetcher("/api/v1/tts/providers", backgroundRequest({ cache: "no-store" }));
    if (!response.ok) {
      if (response.status === 404) return { mode: "off", degraded: false };
      const failure = await responsePayload(response);
      const notConfigured = response.status === 503 && /not configured/i.test(String(failure.error ?? ""));
      return notConfigured ? { mode: "off", degraded: false } : { mode: "unknown", degraded: true };
    }
    const payload = await responsePayload(response);
    const providers = Array.isArray(payload.providers) ? (payload.providers as Array<Record<string, unknown>>) : [];
    const defaultName = typeof payload.default_provider === "string" ? payload.default_provider : "";
    const active = providers.find((provider) => provider?.name === defaultName);
    const healthy = active?.healthy === true && active?.configured === true;
    const moshiProvider = providers.find((provider) => provider?.name === "moshi");
    const moshi = defaultName === "pocket" && moshiProvider?.configured === true ? (moshiProvider.healthy === true ? "ready" : "starting") : undefined;
    return {
      mode: defaultName === "pocket" ? "pocket" : "external",
      degraded: !healthy,
      microphone: await getMicrophone(fetcher),
      ...(moshi ? { moshi } : {}),
    };
  } catch {
    return { mode: "unknown", degraded: true };
  }
}

/** The voice backend's own health check reports whether speech-to-text is up. */
async function getMicrophone(fetcher: typeof fetch): Promise<boolean | null> {
  try {
    const response = await fetcher("/api/v1/health", { cache: "no-store" });
    if (!response.ok) return null;
    const payload = await responsePayload(response);
    return typeof payload.stt_up === "boolean" ? payload.stt_up : null;
  } catch {
    return null;
  }
}

/**
 * Apply the idempotent infrastructure seed (catalog schema + standard access
 * paths). The admin Add model dialog has nothing to offer on a fresh tenant
 * until this has run.
 */
export async function applyTenantSeed(fetcher: typeof fetch = fetch): Promise<TenantSeedReport> {
  const response = await fetcher("/api/chat/proxy/v1/setup/seed", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const payload = await responsePayload(response);
  if (!response.ok) throw new Error(detailOf(payload, `Tenant seed failed (${response.status})`));
  return (payload.report ?? {}) as TenantSeedReport;
}

export async function createInitialAdmin(
  input: InitialAdminInput,
  fetcher: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  const entityId = input.entityId.trim().toLowerCase();
  const displayName = input.displayName.trim();
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(entityId)) {
    throw new Error("Administrator ID must be 2–64 lowercase letters, numbers, underscores, or hyphens");
  }
  if (!displayName) throw new Error("Administrator display name is required");

  const response = await fetcher(`/api/chat/proxy/v1/profiles/user/${encodeURIComponent(entityId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      display_name: displayName,
      ...(input.email?.trim() ? { email: input.email.trim() } : {}),
    }),
  });
  const payload = await responsePayload(response);
  if (!response.ok) throw new Error(detailOf(payload, `Administrator setup failed (${response.status})`));
  return payload;
}

export async function createFirstBot(input: FirstBotInput, fetcher: typeof fetch = fetch): Promise<FirstBotResult> {
  const slug = input.slug.trim().toLowerCase();
  if (!isNewBotSlug(slug)) {
    throw new Error(NEW_BOT_SLUG_RULE);
  }
  if (!input.name.trim()) throw new Error("Bot name is required");
  if (!Number.isInteger(input.endpointId) || (input.endpointId ?? 0) <= 0) {
    throw new Error("Pick a model for the agent");
  }
  if (!input.systemPrompt.trim()) throw new Error("System prompt is required");

  const response = await fetcher("/api/chat/proxy/v1/setup/first-bot", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint_id: input.endpointId,
      slug,
      name: input.name.trim(),
      description: input.description?.trim() ?? "",
      system_prompt: input.systemPrompt,
      ...(input.avatar?.trim() ? { avatar: input.avatar.trim() } : {}),
      ...(input.color?.trim() ? { color: input.color.trim() } : {}),
      ...(input.guideMe !== undefined ? { guide_me: input.guideMe } : {}),
      exposure: input.exposure,
      domains: input.domains,
      voice_enabled: input.voiceEnabled,
    }),
  });
  const payload = await responsePayload(response);
  if (!response.ok) {
    throw new SetupRequestError(detailOf(payload, `First bot setup failed (${response.status})`), response.status);
  }
  return payload as unknown as FirstBotResult;
}

/**
 * Whether a failed `createFirstBot` may still have saved the bot.
 *
 * The route checks the runtime (503 "Agent runtime not ready") and validates
 * (400/409/422) before writing. A later failure, such as the preferences store
 * after the bot row exists, or a lost response, may leave the bot behind.
 */
export function firstBotMayExist(error: unknown): boolean {
  if (error instanceof SetupRequestError) {
    if ([400, 401, 403, 409, 422].includes(error.status)) return false;
    return !(error.status === 503 && error.message.startsWith("Agent runtime not ready"));
  }
  // fetch rejects with TypeError when the request or response was lost.
  return error instanceof TypeError;
}

/** Records tenant preferences through the idempotent setup seed. */
export async function storeTenantPreferences(
  preferences: TenantPreferencesInput,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const response = await fetcher("/api/chat/proxy/v1/setup/seed", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      exposure: preferences.exposure,
      domains: preferences.domains,
      voice_enabled: preferences.voiceEnabled,
    }),
  });
  const payload = await responsePayload(response);
  if (!response.ok) {
    throw new SetupRequestError(detailOf(payload, `Saving your preferences failed (${response.status})`), response.status);
  }
}

/**
 * Creates the first bot, or finishes an earlier attempt that saved it.
 *
 * `pendingSlug` is the slug of an attempt that failed after it may have
 * written the bot (see `firstBotMayExist`). A 409 for that same slug is only
 * resumed when the saved bot matches this submission (endpoint, name,
 * description, prompt); then just the preferences are re-applied. If the
 * user revised the form since, resuming would report settings that were never
 * saved, so that is an error. A 409 for any other slug is a real conflict and
 * is rethrown.
 */
export async function createOrResumeFirstBot(
  input: FirstBotInput,
  pendingSlug: string | null,
  fetcher: typeof fetch = fetch,
): Promise<{ resumed: boolean }> {
  try {
    await createFirstBot(input, fetcher);
    return { resumed: false };
  } catch (error) {
    const slug = input.slug.trim().toLowerCase();
    if (!(error instanceof SetupRequestError) || error.status !== 409 || !pendingSlug || slug !== pendingSlug) {
      throw error;
    }
    const saved = await savedBotProfile(slug, fetcher);
    if (!saved) throw error;
    if (!savedBotMatches(saved, input)) {
      throw new SetupRequestError(
        `Bot '${slug}' was already saved with different settings. Edit it in Tools › Bots, or choose another Bot ID.`,
        409,
      );
    }
    await storeTenantPreferences(input, fetcher);
    return { resumed: true };
  }
}

/** The saved bot's profile, or null when it doesn't exist. */
async function savedBotProfile(slug: string, fetcher: typeof fetch): Promise<Record<string, unknown> | null> {
  const response = await fetcher(`/api/chat/proxy/v1/bots/${encodeURIComponent(slug)}/profile`, { cache: "no-store" });
  if (response.status === 404) return null;
  const payload = await responsePayload(response);
  if (!response.ok) {
    throw new SetupRequestError(detailOf(payload, `Checking the saved bot failed (${response.status})`), response.status);
  }
  return payload;
}

/** Compares the fields `createFirstBot` writes, normalized the same way. */
function savedBotMatches(saved: Record<string, unknown>, input: FirstBotInput): boolean {
  return (
    saved.endpoint_id === input.endpointId &&
    saved.name === input.name.trim() &&
    (saved.description ?? "") === (input.description?.trim() ?? "") &&
    (!input.avatar?.trim() || saved.avatar === input.avatar.trim()) &&
    (!input.color?.trim() || saved.color === input.color.trim()) &&
    saved.system_prompt === input.systemPrompt
  );
}

/** One bot in a preset pack (`GET /v1/setup/bot-presets`, TASK-2516). */
export interface BotPreset {
  ref: string;
  slug: string;
  name: string;
  role: string;
  summary: string;
  icon: string;
  color: string | null;
  pick_if: string;
  differs: string;
  recommended: boolean;
  provider_preference: string[];
  /** Capability tags the preset's bot is created with (its role in a team). */
  tags?: string[];
  /** Its bot will be a coordinator, by capability. */
  coordinates?: boolean;
}

export interface BotPresetPack {
  pack: string;
  title: string;
  description: string;
  builtin: boolean;
  presets: BotPreset[];
}

/** What applying the selection would do for one preset, or what it did. */
export interface BotPresetRow {
  ref: string;
  slug: string;
  name: string;
  /** `failed`: the writer refused this bot (for example its model route); a retry may succeed. */
  action: "create" | "created" | "skip" | "blocked" | "failed";
  reason?: string;
  /** `no_chat_model`: nothing in the library may be this bot's model automatically.
   *  `needs_coordinator`: waits for the install's first coordinator.
   *  `name_taken`: another bot, not a coordinator, has the coordinator's ID. */
  code?: string;
  endpoint_id?: number;
  endpoint?: string;
  note?: string;
}

export interface BotPresetsState {
  packs: BotPresetPack[];
  /** The stored choice, or the recommended one when nothing is stored. */
  selection: string[];
  stored: boolean;
  /** A new install without a coordinator: one is always part of the lineup (TASK-4069). */
  coordinator_required: boolean;
  plan: BotPresetRow[];
}

/** What creating the lineup did, and the bot Setup hands you to. */
export interface BotPresetsResult {
  rows: BotPresetRow[];
  /** The coordinator on a new install; null when there is no bot to open. */
  openBot: string | null;
  /** The install's first coordinator couldn't be created, so no other bot was. */
  coordinatorMissing: boolean;
}

const PRESETS_PATH = "/api/chat/proxy/v1/setup/bot-presets";

export async function getBotPresets(fetcher: typeof fetch = fetch): Promise<BotPresetsState> {
  const response = await fetcher(PRESETS_PATH, { cache: "no-store" });
  const payload = await responsePayload(response);
  if (!response.ok) throw new Error(detailOf(payload, `Bot lineup failed (${response.status})`));
  return payload as unknown as BotPresetsState;
}

/** Per-preset model choice: preset ref to model endpoint ID; omitted presets pick their own. */
export type PresetEndpoints = Record<string, number>;

export async function saveBotPresetSelection(
  selection: string[],
  fetcher: typeof fetch = fetch,
  endpoints?: PresetEndpoints,
): Promise<BotPresetsState> {
  const response = await fetcher(PRESETS_PATH, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ selection, ...(endpoints && Object.keys(endpoints).length ? { endpoints } : {}) }),
  });
  const payload = await responsePayload(response);
  if (!response.ok) throw new Error(detailOf(payload, `Saving the bot lineup failed (${response.status})`));
  return payload as unknown as BotPresetsState;
}

/**
 * Creates the selected bots that can run now; existing bot IDs are left alone.
 * `identities` carries Setup's custom names and icons; a new name also becomes
 * the bot ID, so other bots know it by that name (TASK-3025).
 */
export async function applyBotPresets(
  selection: string[],
  fetcher: typeof fetch = fetch,
  guideMe?: boolean,
  identities?: Record<string, { name?: string; avatar?: string }>,
  endpoints?: PresetEndpoints,
): Promise<BotPresetsResult> {
  const response = await fetcher(PRESETS_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      selection,
      ...(guideMe !== undefined ? { guide_me: guideMe } : {}),
      ...(identities ? { identities } : {}),
      ...(endpoints && Object.keys(endpoints).length ? { endpoints } : {}),
    }),
  });
  const payload = await responsePayload(response);
  if (!response.ok) throw new Error(detailOf(payload, `Adding the lineup bots failed (${response.status})`));
  return {
    rows: (payload.results ?? []) as BotPresetRow[],
    openBot: typeof payload.open_bot === "string" ? payload.open_bot : null,
    coordinatorMissing: payload.coordinator_missing === true,
  };
}
