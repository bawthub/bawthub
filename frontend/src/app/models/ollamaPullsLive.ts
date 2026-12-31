import { requestJson } from "@/lib/apiClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { useSyncExternalStore } from "react";

import { onAppResync } from "@/lib/appResync";
import { isSameConnection } from "./modelProviders";
import { sameOllamaModel } from "./ollamaPull";
import { onAppEvent } from "@/lib/appEvents";

// TASK-3733: the server owns Ollama downloads; a window only watches them.
// `ollama_pulls_changed` frames carry the whole list and the store below keeps
// the newest one.
const BASE = "/api/chat/proxy/v1/models/ollama/pulls";

export interface OllamaPull {
  id: string;
  /** Access path key of the Ollama server it downloads to. */
  access: string;
  model: string;
  /** What to call it on screen; an older server sends none. */
  name?: string;
  context_length: number | null;
  state: "running" | "done" | "failed";
  error: string | null;
  /** Bytes over every part; null until Ollama reports sizes. */
  total: number | null;
  completed: number;
  percent: number;
}

const NONE: readonly OllamaPull[] = [];
let asOf = 0;
let pulls: readonly OllamaPull[] = NONE;
const listeners = new Set<() => void>();
let disconnect: (() => void) | null = null;

/** Keep a server list unless a newer one is already shown. */
export function noteOllamaPulls(body: unknown): void {
  const raw = body as { as_of?: unknown; pulls?: unknown } | null;
  if (!raw || typeof raw.as_of !== "number" || !Array.isArray(raw.pulls) || raw.as_of < asOf) return;
  asOf = raw.as_of;
  pulls = raw.pulls as OllamaPull[];
  listeners.forEach((listener) => listener());
}

async function request(url: string, init: RequestInit, failure: string): Promise<void> {
  noteOllamaPulls(await requestJson<unknown>(url, init, failure));
}

/** Start a download, or join the one already running for this model. Both places that start one show why it didn't. */
export async function startOllamaPull(access: string, model: string, contextLength?: number | null): Promise<OllamaPull | undefined> {
  await request(BASE, failureShownByCaller({
    method: "POST",
    body: JSON.stringify({ access, model, context_length: contextLength ?? null }),
  }), "Couldn't start the download");
  return pulls.find((pull) => isSameConnection(pull.access, access) && sameOllamaModel(pull.model, model));
}

/** Cancel a running download, or clear a finished one from the list. */
export function removeOllamaPull(id: string): Promise<void> {
  return request(`${BASE}/${encodeURIComponent(id)}`, { method: "DELETE" }, "Couldn't cancel the download");
}

function connect(): () => void {
  // A failed read leaves the last list up; the next event or resync repairs it.
  const load = () => { void request(BASE, {}, "Couldn't read the downloads").catch(() => {}); };
  const offChanged = onAppEvent("app:ollama-pulls-changed", (detail) => noteOllamaPulls(detail));
  const offResync = onAppResync(load, undefined, { spread: true });
  load();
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
const subscribeNothing = () => () => {};

/** Running and recent downloads, live. Pass false where no Ollama server is in view. */
export function useOllamaPulls(enabled: boolean): readonly OllamaPull[] {
  return useSyncExternalStore(enabled ? subscribe : subscribeNothing, () => (enabled ? pulls : NONE), () => NONE);
}
