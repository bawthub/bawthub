import { RequestError } from "@/lib/requestError";

export type MediaProviderId = "grok" | "openai" | (string & {});

export interface MediaGenerationRequest {
  prompt: string;
  /** User's text before prompt expansion; only sent when `prompt` was expanded. */
  original_prompt?: string;
  /** Things to avoid; only sent to providers with `negative_prompt` capability. */
  negative_prompt?: string | null;
  provider?: MediaProviderId;
  media_type: "video" | "image";
  model?: string;
  source_image?: string;
  reference_generation_id?: string;
  aspect_ratio?: string;
  duration?: number;
  resolution?: string;
  num_outputs?: number;
  calibration_generation?: number;
}

export interface MediaOutput {
  file_path?: string;
  thumbnail_path?: string;
  file_size_bytes?: number;
  mime_type?: string;
  content_url?: string;
  thumbnail_url?: string;
  width?: number;
  height?: number;
  actual_duration?: number;
}

export interface MediaGeneration {
  id: string;
  status: "pending" | "processing" | "completed" | "failed";
  media_type: "video" | "image";
  prompt: string;
  original_prompt?: string;
  negative_prompt?: string | null;
  revised_prompt?: string;
  progress: number;
  outputs: MediaOutput[];
  provider: MediaProviderId;
  model: string;
  aspect_ratio?: string;
  duration?: number;
  resolution?: string;
  error?: string;
  created_at: string;
  completed_at?: string;
}

export interface MediaGenerationList {
  items: MediaGeneration[];
  total: number;
}

export interface MediaProviderCapabilities {
  provider: MediaProviderId;
  label: string;
  media_types: Array<"image" | "video">;
  default_models: Partial<Record<"image" | "video", string>>;
  models: Partial<Record<"image" | "video", string[]>>;
  image_input: boolean;
  aspect_ratios: Partial<Record<"image" | "video", string[]>>;
  resolutions: Partial<Record<"image" | "video", string[]>>;
  default_aspect_ratios: Partial<Record<"image" | "video", string>>;
  default_resolutions: Partial<Record<"image" | "video", string>>;
  durations?: Partial<Record<"image" | "video", number[]>>;
  default_durations?: Partial<Record<"image" | "video", number>>;
  /** Accepts a negative prompt (things to avoid). */
  negative_prompt?: boolean;
  /** False without the provider's API key (TASK-3682) or, for local video, its GPU service. */
  configured?: boolean;
  /** Why the provider is off, in plain words; null when it can run. */
  unavailable_reason?: string | null;
}

export interface PromptExpansionRequest {
  prompt: string;
  media_type: "video" | "image";
  duration?: number;
  aspect_ratio?: string;
  source_image?: string;
}

export interface PromptExpansion {
  prompt: string;
  original_prompt: string;
  model: string;
  template_key: string;
}

export interface MediaProviderList {
  providers: MediaProviderCapabilities[];
  default_provider: MediaProviderId;
}

export interface LocalVideoModel {
  model: string;
  worker_ready: boolean;
  installed: boolean;
  resident: boolean;
  installing: boolean;
  active: boolean;
  size_bytes: number;
  expected_download_bytes: number;
  cache_path: string;
  error: string | null;
}

export interface LocalVideoGpuStatus {
  /** "asleep": voice owns the GPU with Moshi TTS stopped by its idle timer (STT stays up). */
  owner: "unknown" | "voice" | "asleep" | "video" | "video_calibration";
  handoff_available?: boolean;
  calibration?: {
    supported: boolean; peak_reserved_mib: number; sampled_peak_used_mib: number; baseline_used_mib: number;
    margin_mib: number; required_mib: number; total_mib: number; offload_mode?: string;
  } | null;
  phase: "idle" | "offered" | "draining" | "transitioning" | "recovery_required"
    | "tts_restarting" | "tts_sleeping" | "tts_waking";
  generation: number;
  /** Original first-render grant; reverse offers do not change this identity. */
  calibration_generation?: number | null;
  pending_target: string | null;
  pending_actions: string[];
  next_action: number;
  pending_action: string | null;
  last_job_id: string | null;
  last_error: string | null;
  gpu: {
    ready: boolean;
    observed_at?: string;
    name?: string;
    total_mib?: number;
    free_mib?: number;
    error?: string;
  };
  model: (LocalVideoModel & { worker_uncertain?: boolean; queued?: number }) | null;
  active_video_jobs: number | null;
  video_claims?: string[] | null;
  preflight: {
    switch_ready: boolean;
    issues: string[];
    voice: { active_count: number; active_gpu_work: number; parked: boolean } | null;
  };
}

export const FALLBACK_MEDIA_PROVIDERS: MediaProviderCapabilities[] = [
  {
    provider: "grok",
    label: "Grok",
    media_types: ["image", "video"],
    default_models: { image: "grok-imagine-image", video: "grok-imagine-video" },
    models: { image: ["grok-imagine-image"], video: ["grok-imagine-video"] },
    image_input: true,
    aspect_ratios: {
      image: ["1:1", "2:3", "3:2", "9:16", "16:9", "4:3", "3:4"],
      video: ["16:9", "9:16", "1:1", "4:3", "3:4"],
    },
    resolutions: { image: ["1k", "2k"], video: ["480p", "720p"] },
    default_aspect_ratios: { image: "2:3", video: "16:9" },
    default_resolutions: { image: "1k", video: "720p" },
  },
  {
    provider: "openai",
    label: "OpenAI",
    media_types: ["image"],
    default_models: { image: "gpt-image-2" },
    models: { image: ["gpt-image-2", "gpt-image-1.5", "gpt-image-1"] },
    image_input: true,
    aspect_ratios: { image: ["1:1", "2:3", "3:2"] },
    resolutions: { image: ["1k"] },
    default_aspect_ratios: { image: "1:1" },
    default_resolutions: { image: "1k" },
  },
];

function responseJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    return response
      .json()
      .catch(() => null)
      .then((body: { detail?: string } | null) => {
        throw new RequestError(body?.detail || `Request failed (${response.status})`, response.status);
      });
  }
  return response.json() as Promise<T>;
}

export interface VideoHandoffOffer {
  token: string;
  generation: number;
  expires_at: number;
  target: "video_calibration" | "voice";
  operations: string[];
  warning: string;
}

const postJson = <T,>(url: string, body: unknown): Promise<T> =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(responseJson<T>)
    // A dropped connection says nothing about what the server finished.
    .catch((error: unknown) => {
      if (error instanceof TypeError) throw new Error("Lost contact with the server. Check the GPU panel for what completed.");
      throw error;
    });

export const mediaApi = {
  offerVoiceRestore: (user: string, generation: number): Promise<VideoHandoffOffer> =>
    postJson("/api/media/local-video/handoff/restore/offer", { user, expected_generation: generation }),
  confirmVoiceRestore: (user: string, offer: VideoHandoffOffer): Promise<{ accepted: boolean; generation: number }> =>
    postJson("/api/media/local-video/handoff/restore/confirm",
      { user, expected_generation: offer.generation, token: offer.token, approved: true }),
  /** Re-verify live state (voice parked, Moshi stopped) and take video back after a fence. No side effects. */
  resumeLocalVideo: (user: string, generation: number): Promise<{ owner: string; generation: number }> =>
    postJson("/api/media/local-video/handoff/resume-video", { user, expected_generation: generation }),
  offerVideoHandoff: (user: string, generation: number): Promise<VideoHandoffOffer> =>
    postJson("/api/media/local-video/handoff/offer", { user, expected_generation: generation, calibration: true }),
  confirmVideoHandoff: (user: string, offer: VideoHandoffOffer): Promise<{ generation: number }> =>
    postJson("/api/media/local-video/handoff/confirm",
      { user, expected_generation: offer.generation, token: offer.token, approved: true }),
  localVideoModel: (): Promise<LocalVideoModel> =>
    fetch("/api/media/local-video/model").then(responseJson<LocalVideoModel>),
  localVideoGpu: (): Promise<LocalVideoGpuStatus> =>
    fetch("/api/media/local-video/gpu").then(responseJson<LocalVideoGpuStatus>),
  installLocalVideoModel: (): Promise<LocalVideoModel> =>
    fetch("/api/media/local-video/model/install", { method: "POST" }).then(responseJson<LocalVideoModel>),
  removeLocalVideoModel: (): Promise<LocalVideoModel> =>
    fetch("/api/media/local-video/model", { method: "DELETE" }).then(responseJson<LocalVideoModel>),

  expandPrompt: (data: PromptExpansionRequest, signal?: AbortSignal): Promise<PromptExpansion> =>
    fetch("/api/media/prompts/expand", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal,
    }).then(responseJson<PromptExpansion>),

  create: (data: MediaGenerationRequest): Promise<MediaGeneration> =>
    fetch("/api/media/generations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }).then(responseJson<MediaGeneration>),

  get: (id: string): Promise<MediaGeneration> =>
    fetch(`/api/media/generations/${id}`).then(responseJson<MediaGeneration>),

  providers: async (mediaType?: "image" | "video"): Promise<MediaProviderList> => {
    // Rolling-deploy compatibility: older app processes do not expose the
    // capability endpoint yet. Feature-detect through the existing OpenAPI
    // surface instead of producing a noisy 404, then use the bundled catalog.
    const openApi = await fetch("/api/chat/proxy/openapi.json")
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null) as { paths?: Record<string, unknown> } | null;
    if (!openApi?.paths?.["/v1/media/providers"]) {
      const providers = mediaType
        ? FALLBACK_MEDIA_PROVIDERS.filter((item) => item.media_types.includes(mediaType))
        : FALLBACK_MEDIA_PROVIDERS;
      return { providers, default_provider: "grok" };
    }
    const query = mediaType ? `?media_type=${encodeURIComponent(mediaType)}` : "";
    return fetch(`/api/media/providers${query}`).then(responseJson<MediaProviderList>);
  },

  list: (params?: {
    media_type?: string;
    limit?: number;
    offset?: number;
  }): Promise<MediaGenerationList> => {
    const qs = new URLSearchParams();
    if (params?.media_type) qs.set("media_type", params.media_type);
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.offset) qs.set("offset", String(params.offset));
    return fetch(`/api/media/generations?${qs}`).then(responseJson<MediaGenerationList>);
  },

  delete: (id: string): Promise<void> =>
    fetch(`/api/media/generations/${id}`, { method: "DELETE" }).then((response) => {
      if (!response.ok) throw new RequestError(`Delete failed (${response.status})`, response.status);
    }),

  contentUrl: (id: string) => `/api/media/generations/${id}/content`,
  thumbnailUrl: (id: string) => `/api/media/generations/${id}/thumbnail`,
};
