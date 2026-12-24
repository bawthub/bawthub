// Choosing an Ollama model's context size (TASK-3744). llm-bawt loads the model
// at a size to see what it costs, and makes the version that serves it.

import { backgroundRequest } from "@/lib/backgroundRequest";

const K = 1024;
/** Tried on the server. Past the last one only the model's maximum is offered, untried. */
const TRIED = [64 * K, 128 * K, 256 * K];
const SMALLER = 32 * K;
/** Answering slower than this share of the smallest size means part of the model left the GPU. */
const SLOWDOWN = 0.7;

export interface SizeTrial {
  loaded: boolean;
  /** Memory in use, or null when Ollama's number can't be trusted. */
  bytes: number | null;
  /** Ollama itself reports part of the model outside the GPU. */
  spilled: boolean;
  /** None of the model is on a GPU. null = Ollama's answer doesn't say. */
  cpu?: boolean | null;
  /** Tokens per second. */
  speed: number | null;
}

/**
 * "slow" = too big for the GPU, so part of it runs from regular memory. "none" = it doesn't load.
 * "cpu" = it loads, but the server runs it without a GPU (TASK-3851).
 */
export type SizeFit = "gpu" | "slow" | "none" | "cpu";

export interface SizeOption {
  tokens: number;
  /** null = not tried. */
  fit: SizeFit | null;
  bytes: number | null;
}

export interface SizeCheck {
  options: SizeOption[];
  /** The largest size that fits on the GPU, the smallest offered without a GPU, or null when nothing fits. */
  recommended: number | null;
  /** False when Ollama didn't say where the model runs, so no GPU verdict may be shown. */
  gpuKnown: boolean;
}

export function sizeLabel(tokens: number): string {
  if (tokens >= K * K && tokens % (K * K) === 0) return `${tokens / (K * K)}M`;
  return tokens % K === 0 ? `${tokens / K}K` : tokens.toLocaleString("en-US");
}

/** The sizes to offer before anything is known about the GPU. */
export function sizeChoices(maximum: number): number[] {
  return [...TRIED.filter((size) => size < maximum), maximum];
}

/** `options` with `tokens` among them, so a size offered elsewhere stays visible. */
export function withSize(options: SizeOption[], tokens: number | null): SizeOption[] {
  if (tokens === null || options.some((option) => option.tokens === tokens)) return options;
  return [...options, { tokens, fit: null, bytes: null }].sort((a, b) => a.tokens - b.tokens);
}

/**
 * Find the largest size that fits: the smallest size sets the normal speed, then
 * the rest are tried from the top until one keeps up. Loads as few as possible.
 * Without a GPU no size is "too big for the GPU" and each load is slow, so one load is enough.
 */
export async function checkSizes(maximum: number, attempt: (tokens: number) => Promise<SizeTrial>): Promise<SizeCheck> {
  const choices = sizeChoices(maximum);
  const top = TRIED[TRIED.length - 1];
  const tried = choices.filter((size) => size <= top);
  const trials = new Map<number, SizeTrial>();
  // A model whose only size is past the tried ones has nothing to try.
  const base = tried[0];
  const first = await attempt(base);
  trials.set(base, first);
  const fitOf = (trial: SizeTrial): SizeFit => {
    if (!trial.loaded) return "none";
    if (trial.cpu) return "cpu";
    const slowed = trial.speed !== null && first.speed !== null && trial.speed < first.speed * SLOWDOWN;
    return trial.spilled || slowed ? "slow" : "gpu";
  };

  if (fitOf(first) === "cpu") {
    const smallest = Math.min(base, SMALLER);
    return {
      options: [...new Set([smallest, ...choices])].map((tokens): SizeOption => (
        { tokens, fit: tokens <= base ? "cpu" : null, bytes: tokens === base ? first.bytes : null })),
      recommended: smallest,
      gpuKnown: true,
    };
  }

  let recommended: number | null = null;
  if (fitOf(first) === "gpu") {
    recommended = base;
    for (const size of tried.slice(1).reverse()) {
      const trial = await attempt(size);
      trials.set(size, trial);
      if (fitOf(trial) === "gpu") { recommended = size; break; }
    }
  } else if (base > SMALLER) {
    const trial = await attempt(SMALLER);
    trials.set(SMALLER, trial);
    choices.unshift(SMALLER);
    if (fitOf(trial) === "gpu" || fitOf(trial) === "cpu") recommended = SMALLER;
  }

  const largest = recommended === null ? null : trials.get(recommended)!;
  const options = choices.map((tokens): SizeOption => {
    const trial = trials.get(tokens);
    if (trial) return { tokens, fit: fitOf(trial), bytes: trial.bytes };
    if (tokens > top) return { tokens, fit: null, bytes: null };
    // Untried sizes are above a smallest size that didn't fit, or between two that did, where memory grows evenly.
    if (recommended === null || tokens > recommended) return { tokens, fit: fitOf(first), bytes: null };
    const bytes = first.bytes !== null && largest!.bytes !== null
      ? first.bytes + (largest!.bytes - first.bytes) * (tokens - base) / (recommended - base)
      : null;
    return { tokens, fit: "gpu", bytes };
  });
  return { options, recommended, gpuKnown: ![...trials.values()].some((trial) => trial.loaded && trial.cpu === null) };
}

async function post<T>(path: string, body: object, failure: string, signal?: AbortSignal): Promise<T> {
  // The dialog shows the failure. A 502 here is the Ollama server's, so it must not raise the app's "Reconnecting" notice.
  const response = await fetch(`/api/chat/proxy/v1/models/ollama/context${path}`, backgroundRequest({
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store", signal,
  }));
  const data = await response.json().catch(() => null) as (T & { detail?: unknown }) | null;
  if (!response.ok || !data) throw new Error(typeof data?.detail === "string" ? data.detail : `${failure} (HTTP ${response.status}).`);
  return data;
}

export function trySize(access: string, model: string, tokens: number, signal?: AbortSignal): Promise<SizeTrial> {
  return post("/try", { access, model, context_length: tokens }, "Couldn't check this size", signal);
}

/** The name of the version that serves `model` at this size, made if it doesn't exist. */
export async function setSize(access: string, model: string, tokens: number): Promise<string> {
  return (await post<{ model: string }>("", { access, model, context_length: tokens }, "Couldn't set the context size")).model;
}
