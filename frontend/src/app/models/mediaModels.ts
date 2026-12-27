import { useSyncExternalStore } from "react";

import { requestJson } from "@/lib/apiClient";
import { onAppEvent } from "@/lib/appEvents";
import { onAppResync } from "@/lib/appResync";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import type { ModelProvider } from "@/lib/agentHarness";
import { notify } from "@/lib/notifications/notify";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { providerDisplayName } from "./modelProviders";

// TASK-4127: the picture and video models someone added, and the default for
// each. The server owns the list; `media_models_changed` carries all of it.
const BASE = "/api/media/models";

export type MediaKind = "image" | "video";

export interface MediaModel {
  id: number;
  kind: MediaKind;
  provider: string;
  model_id: string;
  display_name: string;
  /** Can work from a photo; null when the provider doesn't say. */
  image_input: boolean | null;
  /** List price of one picture; null when the provider doesn't list one. */
  price_usd: number | null;
  /** How long recent ones took here. */
  seconds: number | null;
  /** The day the provider switches it off, as YYYY-MM-DD. */
  shutdown_date: string | null;
  /** Past its shutdown date, or missing from the provider's list. */
  gone: boolean;
}

export interface MediaModelLibrary {
  models: MediaModel[];
  defaults: Record<MediaKind, number | null>;
}

/** One model a provider's key can use, as the provider lists it now. */
export interface ListedMediaModel extends Pick<MediaModel, "model_id" | "display_name" | "image_input" | "price_usd" | "seconds" | "shutdown_date"> {
  added: boolean;
  /** Known to make this kind; otherwise it needs one test picture first. */
  proven: boolean;
}

export interface MediaModelTest {
  ok: boolean;
  message?: string | null;
  seconds?: number | null;
  /** Data URLs: the photo we sent and the picture that came back. */
  sample?: string | null;
  result?: string | null;
}

export type MediaModelRef = Pick<MediaModel, "kind" | "provider" | "model_id">;

interface LibraryState {
  library: MediaModelLibrary | null;
  /** Why the first read failed; cleared by the next answer. */
  error: string | null;
}

const EMPTY: LibraryState = { library: null, error: null };
let state = EMPTY;
// A read that began before an event or a save must not put the old list back.
let version = 0;
const listeners = new Set<() => void>();
let disconnect: (() => void) | null = null;

function show(next: LibraryState): void {
  state = next;
  listeners.forEach((listener) => listener());
}

/** Show a library the server just sent. */
export function noteMediaModels(body: unknown): void {
  const raw = body as Partial<MediaModelLibrary> | null;
  if (!raw || !Array.isArray(raw.models) || !raw.defaults) return;
  version += 1;
  show({ library: { models: raw.models, defaults: raw.defaults }, error: null });
}

async function load(): Promise<void> {
  const began = version;
  try {
    const body = await requestJson<unknown>(BASE, {}, "Couldn't load picture and video models");
    if (began === version) noteMediaModels(body);
  } catch (reason) {
    // The last list stays up; the next event or reconnect repairs it.
    if (began === version && !state.library) {
      show({ library: null, error: reason instanceof Error ? reason.message : "Couldn't load picture and video models" });
    }
  }
}

/** Read the library again, after a failed first read. */
export function reloadMediaModels(): void {
  show({ ...state, error: null });
  void load();
}

function connect(): () => void {
  const offChanged = onAppEvent("app:media-models-changed", (detail) => noteMediaModels(detail));
  const offResync = onAppResync(() => void load(), undefined, { spread: true });
  void load();
  return () => { offChanged(); offResync(); };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  disconnect ??= connect();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { disconnect?.(); disconnect = null; }
  };
}

/** The picture and video models in the library, live. */
export function useMediaModels(): LibraryState {
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}

async function save(url: string, init: RequestInit, failure: string): Promise<MediaModelLibrary> {
  const began = version;
  const library = await requestJson<MediaModelLibrary>(url, init, failure);
  // Anything shown since may be newer than this reply, so drop it then: the
  // server sends the saved list to every window as an event too.
  if (began === version) noteMediaModels(library);
  return library;
}

export const mediaModelsApi = {
  // Finding, testing and adding a model happen in the Add model window, which shows what failed.
  available: async (provider: string, kind: MediaKind, signal?: AbortSignal): Promise<ListedMediaModel[]> =>
    (await requestJson<{ models: ListedMediaModel[] }>(
      `${BASE}/available?${new URLSearchParams({ provider, kind })}`, failureShownByCaller({ signal }), "Couldn't get the model list")).models,
  test: (model: MediaModelRef): Promise<MediaModelTest> =>
    requestJson(`${BASE}/test`, failureShownByCaller({ method: "POST", body: JSON.stringify(model) }), "Couldn't make the test picture"),
  add: (model: MediaModelRef, makeDefault: boolean): Promise<MediaModelLibrary> =>
    save(BASE, failureShownByCaller({ method: "POST", body: JSON.stringify({ ...model, make_default: makeDefault }) }), "Couldn't add the model"),
  rename: (id: number, name: string): Promise<MediaModelLibrary> =>
    save(`${BASE}/${id}`, { method: "PATCH", body: JSON.stringify({ display_name: name }) }, "Couldn't rename the model"),
  makeDefault: (id: number): Promise<MediaModelLibrary> =>
    save(`${BASE}/${id}`, { method: "PATCH", body: JSON.stringify({ is_default: true }) }, "Couldn't change the default"),
  remove: (id: number): Promise<MediaModelLibrary> =>
    save(`${BASE}/${id}`, { method: "DELETE" }, "Couldn't remove the model"),
};

/** Make a model the default and say so; false when the server refused. */
export async function changeMediaDefault(model: MediaModel): Promise<boolean> {
  try {
    await mediaModelsApi.makeDefault(model.id);
    notify.success(`${KIND_WORDS[model.kind].title} now ${model.kind === "image" ? "use" : "uses"} ${model.display_name}.`);
    return true;
  } catch (reason) {
    notifyRequestFailure(reason, "Couldn't change the default", { source: "Models" });
    return false;
  }
}

/* ---------- Reading the library ---------- */

export function modelsOfKind(library: MediaModelLibrary | null, kind: MediaKind): MediaModel[] {
  return library?.models.filter((model) => model.kind === kind) ?? [];
}

export function defaultMediaModel(library: MediaModelLibrary | null, kind: MediaKind): MediaModel | undefined {
  const id = library?.defaults[kind];
  return id == null ? undefined : library?.models.find((model) => model.id === id);
}

/* ---------- Words ---------- */

/** "Pictures now use…" / "Default for pictures". */
export const KIND_WORDS: Record<MediaKind, { many: string; one: string; title: string }> = {
  image: { many: "pictures", one: "picture", title: "Pictures" },
  video: { many: "video", one: "video", title: "Video" },
};

const VENDOR: Record<string, string> = { grok: "xai", "local-video": "local" };

/** A media provider's vendor key, for its brand mark and name. */
export const mediaVendor = (provider: string): string => VENDOR[provider] ?? provider;
export const mediaCompany = (provider: string): string => providerDisplayName(mediaVendor(provider));
/** The provider's group in the shared model picker look. */
export const mediaBucket = (provider: string): ModelProvider => (mediaVendor(provider) === "xai" ? "grok" : mediaVendor(provider)) as ModelProvider;
export const isLocalMedia = (provider: string): boolean => mediaVendor(provider) === "local";
export const mediaConnection = (provider: string): string => isLocalMedia(provider) ? "This computer" : `${mediaCompany(provider)} API key`;

const pad = (value: number) => String(value).padStart(2, "0");

/** A calendar day, read as local so it never shows the day before. */
function calendarDay(date: string): Date | null {
  const [year, month, day] = date.split("-").map(Number);
  return year && month && day ? new Date(year, month - 1, day) : null;
}

export function shutdownDay(date: string): string {
  return calendarDay(date)?.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) ?? date;
}

/** The provider has switched it off. The server refuses it from the same (UTC) day. */
export function hasEnded(model: Pick<MediaModel, "shutdown_date">, now = new Date()): boolean {
  const today = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
  return model.shutdown_date !== null && model.shutdown_date <= today;
}

/** A short warning for a model that ended, is missing or will end; null when it is fine. */
export function modelWarning(model: Pick<MediaModel, "provider" | "shutdown_date" | "gone">): string | null {
  if (hasEnded(model)) return `No longer offered by ${mediaCompany(model.provider)}`;
  if (model.gone) return `Not in ${mediaCompany(model.provider)}'s list any more`;
  return model.shutdown_date ? `Shuts down ${shutdownDay(model.shutdown_date)}` : null;
}

/** The same warning as a full sentence, for the default everyone uses. Only whoever can change it is told to. */
export function modelWarningSentence(model: MediaModel, canChange = true): string | null {
  const company = mediaCompany(model.provider);
  if (hasEnded(model)) {
    return `${company} no longer offers this model. You can't make ${KIND_WORDS[model.kind].many} with it, so ${canChange ? "pick another" : "an admin needs to pick another"}.`;
  }
  if (model.gone) return `${company} no longer lists this model, so it may stop working.`;
  return model.shutdown_date ? `${company} shuts this model down on ${shutdownDay(model.shutdown_date)}. It works until then.` : null;
}

export function priceText(price: number | null): string | null {
  if (price === null) return null;
  // Two decimals like money, more only when the price has them.
  const amount = price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return `$${amount} a picture`;
}

export function secondsText(seconds: number | null | undefined): string | null {
  return seconds == null ? null : `${Math.max(1, Math.round(seconds))} s`;
}

/** Price and speed, whichever are known: "$0.06 a picture · about 19 s". */
export function modelFacts(model: Pick<MediaModel, "provider" | "price_usd" | "seconds">): string {
  const time = secondsText(model.seconds);
  return [priceText(model.price_usd), time && `about ${time}`].filter(Boolean).join(" · ");
}
