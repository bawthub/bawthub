/**
 * TASK-4077: what setup's Connect step offers and says. Links, prices and
 * company names live here and nowhere else.
 */
import type { ConnectionBilling, FailedConnection } from "./connection";

export type PanelKind = "claude" | "chatgpt" | "chatgpt-app" | "key" | "local" | "none";

/** What the person said they have. */
export interface Answer {
  panel: PanelKind;
  /** The one connection meant, when the answer names it. */
  provider?: string;
  /** Finishes "You have: …". */
  have: string;
}

export const OPENROUTER_URL = "https://openrouter.ai/settings/credits";
export const OPENROUTER_KEYS_URL = "https://openrouter.ai/settings/keys";

/** Checked December 2026: openrouter.ai/docs/faq (card fee) and claude.com/pricing. US dollars, before tax. */
const OPENROUTER_CREDIT = 5;
const OPENROUTER_CARD_FEE = 0.8;
const PLAN_PER_MONTH = 20;

const dollars = (amount: number) => `$${amount.toFixed(2)}`;

export const COST = {
  credit: dollars(OPENROUTER_CREDIT),
  fee: dollars(OPENROUTER_CARD_FEE),
  total: dollars(OPENROUTER_CREDIT + OPENROUTER_CARD_FEE),
  about: `$${Math.round(OPENROUTER_CREDIT + OPENROUTER_CARD_FEE)}`,
  topUp: `$${OPENROUTER_CREDIT}`,
  plan: `$${PLAN_PER_MONTH}`,
};

export const ANSWERS: { answer: Answer; icon: string; label: string; about: string }[] = [
  { answer: { panel: "claude", provider: "claude", have: "a Claude plan" }, icon: "✳️", label: "A Claude plan", about: "Pro or Max. You sign in with your Claude account." },
  { answer: { panel: "chatgpt", provider: "codex", have: "a ChatGPT plan" }, icon: "💬", label: "A ChatGPT plan", about: "Plus, Pro or Business. You sign in with your ChatGPT account." },
  { answer: { panel: "key", have: "an API key" }, icon: "🔑", label: "An API key", about: "A long code from an AI company. If that means nothing to you, you don’t have one." },
  { answer: { panel: "local", have: "a model on this computer" }, icon: "🖥️", label: "A model on this computer", about: "You already run Ollama or llama.cpp." },
  { answer: { panel: "none", provider: "openrouter", have: "nothing yet" }, icon: "👋", label: "None of these", about: `We’ll show you the easiest way to start. It costs about ${COST.about}.` },
];

interface MoreRow { provider: string; panel: PanelKind; label: string; about: string }

/** Every connection setup supports, for someone who knows which one they want. */
export const MORE: { title: string; rows: MoreRow[] }[] = [
  {
    title: "Sign in with a plan",
    rows: [
      { provider: "claude", panel: "claude", label: "Claude", about: "Pro or Max" },
      { provider: "codex", panel: "chatgpt", label: "ChatGPT", about: "The usual way to use a ChatGPT plan" },
      { provider: "chatgpt-app", panel: "chatgpt-app", label: "ChatGPT app", about: "A second way in, if the first won’t work" },
      { provider: "claude-setup-token", panel: "key", label: "Claude, with a long-lived token", about: "If signing in won’t stay connected" },
    ],
  },
  {
    title: "Paste a key",
    rows: [
      { provider: "openrouter", panel: "key", label: "OpenRouter", about: "Many companies’ models, one bill" },
      { provider: "anthropic-api", panel: "key", label: "Anthropic", about: "Claude, billed by use" },
      { provider: "openai-api", panel: "key", label: "OpenAI", about: "GPT, billed by use" },
      { provider: "xai", panel: "key", label: "xAI", about: "Grok" },
      { provider: "kimi-coding", panel: "key", label: "Kimi For Coding", about: "Kimi’s monthly coding plan" },
      { provider: "moonshot", panel: "key", label: "Moonshot", about: "Kimi, billed by use" },
      { provider: "zai", panel: "key", label: "Z.AI", about: "GLM" },
    ],
  },
  {
    title: "On your own computer",
    rows: [
      { provider: "ollama", panel: "local", label: "Ollama", about: "The most common one" },
      { provider: "llama-server", panel: "local", label: "llama.cpp server", about: "If you run your own server" },
    ],
  },
];

/** Each connection as a sentence calls it, and what its models are called. */
const NAMES: Record<string, { name: string; models?: string }> = {
  claude: { name: "Claude" },
  "claude-setup-token": { name: "Claude" },
  codex: { name: "ChatGPT" },
  "chatgpt-app": { name: "ChatGPT" },
  openrouter: { name: "OpenRouter" },
  "anthropic-api": { name: "Anthropic", models: "Claude" },
  "openai-api": { name: "OpenAI", models: "OpenAI" },
  xai: { name: "xAI", models: "Grok" },
  "kimi-coding": { name: "Kimi For Coding", models: "Kimi" },
  moonshot: { name: "Moonshot", models: "Kimi" },
  zai: { name: "Z.AI", models: "GLM" },
  ollama: { name: "Ollama" },
  "llama-server": { name: "llama.cpp" },
};

export const connectionName = (provider: string): string => NAMES[provider]?.name ?? provider;

/** "You have: …" for a connection made earlier. */
export function haveFor(provider: string): string {
  return ANSWERS.find(({ answer }) => answer.provider === provider && answer.panel !== "none")?.answer.have
    ?? MORE.flatMap((group) => group.rows).find((row) => row.provider === provider)?.label ?? connectionName(provider);
}

const KEY_PREFIXES: [RegExp, string][] = [
  [/^sk-ant-oat/, "claude-setup-token"],
  [/^sk-ant-/, "anthropic-api"],
  [/^sk-or-/, "openrouter"],
  [/^sk-(proj|svcacct)-/, "openai-api"],
  [/^xai-/, "xai"],
];

/** The connection a key belongs to, when its first letters say so. */
export function providerForKey(key: string): string | null {
  return KEY_PREFIXES.find(([prefix]) => prefix.test(key.trim()))?.[1] ?? null;
}

/** The companies whose keys look alike. */
export const UNMARKED_KEYS = [
  { provider: "openai-api", label: "OpenAI" },
  { provider: "kimi-coding", label: "Kimi For Coding" },
  { provider: "moonshot", label: "Moonshot (Kimi)" },
  { provider: "zai", label: "Z.AI" },
];

/** The button that opens the full model list. */
export function seeAllLabel(connection: { provider_id: string; billing: ConnectionBilling; model_count: number }): string {
  switch (connection.billing) {
    case "claude-plan":
    case "chatgpt-plan": return "See every model on this plan";
    case "local": return connection.provider_id === "ollama" ? "See every model on this computer" : "See every model on this server";
    case "openrouter": return `See all ${connection.model_count} models`;
    default: return `See every ${NAMES[connection.provider_id]?.models ?? connectionName(connection.provider_id)} model`;
  }
}

export function smallJobsText(billing: ConnectionBilling): string {
  const what = billing === "claude-plan" ? "A Claude plan" : billing === "chatgpt-plan" ? "A ChatGPT plan" : "This connection";
  return `${what} can’t run these small jobs, so they need a second connection. Chat works without it, and you can add it later in Settings.`;
}

/** What went wrong, and what to do about it. */
export interface Problem { title: string; help: string }

const isPlan = (provider: string) => ["claude", "claude-setup-token", "codex", "chatgpt-app"].includes(provider);

const REFUSED_KEY: Problem = { title: "That key wasn’t accepted.", help: "Part of it may be missing. Copy the whole key and paste it again." };
export const REFUSED_CODE: Problem = { title: "Claude didn’t accept that code.", help: "Open the sign-in page again for a new one." };

/** Why saving a key failed. The server's words say whether the company was even reached. */
export function saveKeyProblem(provider: string, message: string): Problem {
  return /reach|timed? ?out|unavailable|HTTP 5\d\d|provider error|request failed|failed to fetch|NetworkError/i.test(message)
    ? { title: `We couldn’t check the key with ${connectionName(provider)}.`, help: "Wait a minute, then press Connect again. Your key is still filled in." }
    : REFUSED_KEY;
}

export function addressProblem(provider?: string): Problem {
  return { title: "Nothing answered at that address.", help: `Check that ${connectionName(provider ?? "ollama")} is running, then try again.` };
}

/** Why the test message got no answer. */
export function checkProblem({ status, provider_id, detail }: Pick<FailedConnection, "status" | "provider_id" | "detail">): Problem {
  const name = connectionName(provider_id);
  const plan = isPlan(provider_id);
  const local = provider_id === "ollama" || provider_id === "llama-server";
  if (status === "no_credit") {
    if (plan) return { title: `${name} is connected, but your plan has reached its limit for now.`, help: "Try again when it resets, or change your answer to use something else." };
    return { title: "The key works, but the account has no credit.", help: `Add ${provider_id === "openrouter" ? COST.topUp : "credit"} on ${name}, then press Connect again. Your key is still filled in.` };
  }
  if (status === "refused") {
    return plan ? { title: `${name} didn’t accept the sign-in.`, help: "Sign in once more." } : REFUSED_KEY;
  }
  if (status === "no_models") {
    return local ? { title: `${name} is running, but it has no model your bots can use.`, help: detail ?? "Download one, then try again." }
      : { title: `${name} is connected, but it offers no model your bots can use.`, help: "Change your answer to use something else." };
  }
  return { title: `${name} is connected, but the test message got no answer.`, help: local
    ? "A large model can take a few minutes to load. Try again, or use a smaller one."
    : "This usually passes. Wait a minute, then try again." };
}
