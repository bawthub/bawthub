/** TASK-4073: what the start page says about this install, from facts already on hand. */
import type { ModelEndpoint } from "@/lib/api-types";
import type { SignInPosture, VoiceStatus } from "@/app/setup/api";
import { endpointVendor, isLocalAccess, isOllamaAccess, LLAMA_SERVER_ACCESS, OLLAMA_CLOUD, providerDisplayName } from "@/app/models/modelProviders";
import type { JobModel } from "@/app/tools/jobModel";
import type { InstallFacts } from "@/lib/firstRun";

export interface InstallRow { name: string; value: string; detail?: string; link?: { label: string; href: string } }

type Route = Pick<ModelEndpoint, "display_name" | "access_path_key" | "access_vendor" | "auth_mechanism" | "engine_kind" | "upstream_model_id" | "model_key">;

export interface ModelUse {
  /** "Claude Opus" */
  name: string;
  /** Runs on the user's own hardware, so answers cost nothing. */
  local: boolean;
  /** What each answer uses up: "your Claude plan". Null for a local model. */
  paid: string | null;
  /** What each daily report costs, as a sentence. */
  report: string;
  row: InstallRow;
}

const PLANS: Record<string, string> = { anthropic: "Claude", openai: "ChatGPT", xai: "Grok" };
/** Monthly plans reached with a key instead of a sign-in. */
const PLANS_BY_KEY = new Set(["kimi"]);

/** Where a model on the user's own hardware runs; null for an online one. */
function ownHardware(route: Route): string | null {
  if (endpointVendor(route) === OLLAMA_CLOUD || !isLocalAccess({ key: route.access_path_key, engine_kind: route.engine_kind })) return null;
  // A llama.cpp server is connected by address, so it may be another computer.
  return route.access_path_key === LLAMA_SERVER_ACCESS ? "on your own hardware" : "on this computer";
}

/** How background jobs reach their model: "through your OpenRouter key". */
export function jobsThrough(route: Route): string {
  const vendor = endpointVendor(route);
  if (vendor === OLLAMA_CLOUD) return "through your Ollama account";
  return ownHardware(route) ?? `through your ${providerDisplayName(vendor)} ${route.auth_mechanism === "api-key" ? "key" : "account"}`;
}

/** How the bot's model is reached and what using it costs. */
export function modelUse(route: Route): ModelUse {
  const name = route.display_name;
  if (endpointVendor(route) === OLLAMA_CLOUD) {
    const paid = "your Ollama account";
    return { name, local: false, paid, report: `Each report is one short request on ${paid}.`,
      row: { name: "Model", value: `${name}, on ${paid}`, detail: `Runs on ${providerDisplayName(OLLAMA_CLOUD)}` } };
  }
  const where = ownHardware(route);
  if (where) {
    const through = isOllamaAccess({ key: route.access_path_key, engine_kind: route.engine_kind }) ? ", through Ollama"
      : route.access_path_key === LLAMA_SERVER_ACCESS ? ", through llama.cpp" : "";
    return { name, local: true, paid: null, report: `Reports run ${where}, so they cost nothing.`, row: { name: "Model", value: `${name}, ${where}`, detail: `Free to use${through}` } };
  }
  const vendor = providerDisplayName(route.access_vendor);
  const key = route.access_vendor.toLowerCase();
  const plan = route.auth_mechanism === "oauth" || PLANS_BY_KEY.has(key);
  const paid = plan ? `your ${PLANS[key] ?? vendor} plan` : `your ${vendor} account`;
  const report = plan ? `Each report is one short request on ${paid}.`
    : key === "openrouter" ? "Each report is one short request, paid from your OpenRouter credit."
    : `Each report is one short request, billed to ${paid}.`;
  return { name, local: false, paid, report, row: { name: "Model", value: `${name}, on ${paid}` } };
}

const list = (parts: (string | false | undefined)[]) => parts.filter(Boolean).join(", ");

/** The computer and its graphics card, as far as the installer could tell. */
export function hardwareRows(facts: InstallFacts, use: ModelUse | null): InstallRow[] {
  const rows: InstallRow[] = [];
  const computer = list([facts.system, facts.processor, !!facts.memory_gb && `${facts.memory_gb} GB memory`]);
  if (computer) rows.push({ name: "Computer", value: computer, ...(facts.disk_free_gb ? { detail: `${facts.disk_free_gb} GB free` } : {}) });
  if (facts.graphics && facts.graphics_usable) {
    rows.push({
      name: "Graphics card", value: list([facts.graphics, !!facts.graphics_memory_gb && `${facts.graphics_memory_gb} GB`]),
      detail: use?.paid ? `It may be able to write your reports without using ${use.paid}.` : "BawtHub can run free models on it.",
    });
  } else if (computer) {
    rows.push({ name: "Graphics card", value: "None that BawtHub can use", detail: "Everything works without one. Reports just take longer to write." });
  }
  return rows;
}

/** Null while unknown: a row never guesses. */
export function voiceRow(voice: VoiceStatus | undefined): InstallRow | null {
  switch (voice?.mode) {
    case "pocket": return { name: "Voice", value: "On", detail: "Runs on this computer, no account needed" };
    case "external": return { name: "Voice", value: "On" };
    case "off": return { name: "Voice", value: "Off" };
    default: return null;
  }
}

const JOBS = "Background jobs";

/** What does chat titles, summaries and memory search. Null while unknown. */
export function jobsRow(jobs: Pick<JobModel, "state" | "stale" | "ref" | "endpoint">, canAdd: boolean): InstallRow | null {
  if (jobs.state !== "ready") return null;
  if (jobs.endpoint) {
    return { name: JOBS, value: `On, using ${jobs.endpoint.display_name} ${jobsThrough(jobs.endpoint)}`, detail: "Chat titles, summaries and memory search" };
  }
  // A failed refresh can't show that no model is there.
  if (jobs.stale) return null;
  return { name: JOBS, value: "Off",
    detail: jobs.ref ? "The model they used isn’t available any more" : "Chat titles, summaries and memory search need a model",
    ...(canAdd ? { link: { label: "Add one", href: "/settings/models" } } : {}) };
}

const SEARCH_NAMES: Record<string, string> = { tavily: "Tavily", brave: "Brave", reddit: "Reddit" };

export function searchRow(provider: string | null | undefined): InstallRow | null {
  if (provider === undefined) return null;
  if (!provider) return { name: "Web search", value: "Off" };
  if (provider === "duckduckgo") return { name: "Web search", value: "On", detail: "No key needed" };
  const through = SEARCH_NAMES[provider];
  return { name: "Web search", value: "On", ...(through ? { detail: `Through ${through}` } : {}) };
}

export function signInRow(posture: SignInPosture | null | undefined): InstallRow | null {
  switch (posture?.sessionMode) {
    case "on": return { name: "Sign-in", value: "Everyone signs in" };
    case "enroll": return { name: "Sign-in", value: "Being set up", detail: "Not everyone has to sign in yet" };
    case "off": return { name: "Sign-in", value: "Off", detail: "Anyone on your network can use BawtHub" };
    default: return null;
  }
}
