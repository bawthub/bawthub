/**
 * Hear a voice before adding it (TASK-1797). Every audition is rendered by the
 * provider that will speak the voice once added — never a raw source file and
 * never a substitute voice. Backend: bawthub/tts/voice_add_route.py.
 */

import { apiError } from "@/lib/apiClient";
import { backgroundRequest } from "@/lib/backgroundRequest";
import { fetchAlbaPreview } from "@/app/voiceCloning/cloningApi";
import { fetchReference, type VoiceEntry } from "./moshiVoiceLibrary";

/** Editable default line; the UI lets the user change it before playing. */
export const DEFAULT_AUDITION_TEXT = "Hello! This is how I would sound reading your replies.";
export const MAX_AUDITION_CHARS = 400;

export type AuditionSource =
  /** A catalog voice by its engine value: Moshi path_on_server, Azure voice id. */
  | { kind: "engine"; provider: "moshi" | "azure" | "grok"; voice: string }
  /** A library recording cloned in memory by Pocket; nothing is stored. */
  | { kind: "pocket"; entry: VoiceEntry }
  /** A personal WAV auditioned in memory before registration. */
  | { kind: "pocket-file"; file: File }
  /** TASK-2616: a listed voice (picker id); blank text means the server's fixed preview line. */
  | { kind: "listed"; voice: string }
  /** An OpenAI live call voice, recorded once and shipped with the app, so hearing it costs
   *  nothing. Recorder: scripts/record_live_voices.py. */
  | { kind: "call"; voice: string }
  /** A saved voice with unsaved tuning, or a mix; blank text means the server's
   *  preview line. `keep` when the body says everything the clip depends on. */
  | { kind: "preview"; key: string; body: PreviewBody; keep?: boolean }
  /** Alba, spoken by Pocket whether or not she is in the voice list. */
  | { kind: "alba" };

export type PreviewBody = {
  voice: string; text?: string; mix?: { voice: string; weight: number }[]; speed?: number;
  [tuning: string]: unknown;
};

const fileKeys = new WeakMap<File, string>();
let nextFileKey = 0;
export function auditionKey(source: AuditionSource): string {
  if (source.kind === "pocket-file") {
    let key = fileKeys.get(source.file);
    if (!key) { key = `pocket-file:${++nextFileKey}`; fileKeys.set(source.file, key); }
    return key;
  }
  if (source.kind === "listed" || source.kind === "call") return `${source.kind}:${source.voice}`;
  if (source.kind === "preview") return source.key;
  if (source.kind === "alba") return "alba";
  return source.kind === "pocket"
    ? `pocket:${source.entry.referenceUrl ?? source.entry.path}`
    : `${source.provider}:${source.voice}`;
}

/** What a rendered clip is kept under; null when it must be rendered afresh. */
export function clipCacheKey(source: AuditionSource, text: string): string | null {
  if (source.kind === "preview") return source.keep ? JSON.stringify(source.body) : null;
  return `${auditionKey(source)}\n${text}`;
}

/** WAV bytes of `text` spoken in `source`'s voice; throws the server's reason. */
export async function fetchAudition(
  backendServerUrl: string,
  source: AuditionSource,
  text: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<Blob> {
  if (source.kind === "alba") return fetchAlbaPreview(signal, fetchFn);
  if (source.kind === "call") {
    const clip = await fetchFn(`/voice-samples/openai-live/${encodeURIComponent(source.voice)}.mp3`, backgroundRequest({ signal }));
    if (!clip.ok) throw new Error("This voice has no sample.");
    return clip.blob();
  }
  if (!backendServerUrl) throw new Error("The voice service isn't ready yet. Try again in a moment.");
  // The voice's own row says why it couldn't play, so the app-wide notice stays quiet.
  const post = (path: string, init: RequestInit) =>
    fetchFn(`${backendServerUrl}${path}`, backgroundRequest({ method: "POST", signal, ...init }));
  const json = (body: object): RequestInit => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let response: Response;
  if (source.kind === "listed") {
    response = await post("/v1/tts/voice-sample", json({ voice: source.voice, ...(text.trim() ? { text } : {}) }));
  } else if (source.kind === "preview") {
    response = await post("/v1/tts/preview", json(source.body));
  } else if (source.kind === "pocket" || source.kind === "pocket-file") {
    const form = new FormData();
    form.set("text", text);
    form.set("reference", source.kind === "pocket" ? await fetchReference(source.entry, fetchFn) : source.file);
    response = await post("/v1/tts/audition/pocket", { body: form });
  } else {
    response = await post("/v1/tts/audition", json({ provider: source.provider, voice: source.voice, text }));
  }
  if (!response.ok) throw await apiError(response, "Preview failed");
  return response.blob();
}
