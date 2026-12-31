/**
 * TASK-4077: what setup's Connect step offers and says. Links, prices and
 * company names live here and nowhere else.
 */
import { isOllamaCloudModel, OLLAMA_CLOUD, providerDisplayName } from "@/app/models/modelProviders";
import type { ConnectionBilling, FailedConnection, ModelChoice, ReadyConnection } from "./connection";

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
      { provider: "ollama", panel: "local", label: "Ollama", about: "The default for “A model on this computer”" },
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

const OLLAMA_CLOUD_NAME = providerDisplayName(OLLAMA_CLOUD);
/** Ollama also lists models that run on its own servers, under any name (TASK-4640). Undefined when nothing says where. */
const onOllamaCloud = (provider: string, { model_id, remote }: Pick<ModelChoice, "model_id" | "remote">) =>
  provider === "ollama" && (isOllamaCloudModel(model_id) || remote);

type ModelInUse = Pick<ReadyConnection, "provider_id" | "model_id" | "options">;
const inUseOnCloud = ({ provider_id, model_id, options }: ModelInUse) =>
  onOllamaCloud(provider_id, options.find((option) => option.model_id === model_id) ?? { model_id });

/** "You have: …" once a model answered. */
export function haveNow(connection: ModelInUse, answer: Answer | null): string {
  const cloud = inUseOnCloud(connection);
  if (cloud) return `a model on ${OLLAMA_CLOUD_NAME}`;
  if (!answer) return haveFor(connection.provider_id);
  if (cloud === undefined) return "a model in Ollama";
  return answer.panel === "none" ? "an API key" : answer.have;
}

/** Why a model is on the short list, and where it runs when that isn't this computer. */
export function choiceReason(provider: string, option: ModelChoice): string {
  return onOllamaCloud(provider, option) ? `${option.reason} Runs on ${OLLAMA_CLOUD_NAME}, not on this computer.` : option.reason;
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
    case "local": return connection.provider_id === "ollama" ? "See every model in Ollama" : "See every model on this server";
    case "openrouter": return `See all ${connection.model_count} models`;
    default: return `See every ${NAMES[connection.provider_id]?.models ?? connectionName(connection.provider_id)} model`;
  }
}

/** Why these jobs could use another connection. Plans are kept for the bots; a local model takes them on once a bot uses it. */
export function smallJobsText(connection: ModelInUse & Pick<ReadyConnection, "billing">): string {
  const { billing } = connection;
  const cloud = inUseOnCloud(connection);
  if (cloud) {
    return `The model you picked does these too, on ${OLLAMA_CLOUD_NAME}. You can add an OpenRouter key for them instead, now or later in Settings.`;
  }
  if (cloud === undefined) {
    return "The model you picked does these too, but it may be slow. An OpenRouter key can do them faster. You can skip this and add one later in Settings.";
  }
  if (billing === "local") {
    return "The model you picked does these too, but it may be slow. An OpenRouter key can do them faster, though your chat text is then sent online. You can skip this and add one later in Settings.";
  }
  const plan = billing === "claude-plan" ? "Claude" : billing === "chatgpt-plan" ? "ChatGPT" : null;
  return plan
    ? `BawtHub uses your ${plan} plan only for your bots’ own work, so these small extra jobs need a second connection, like an OpenRouter key. Chat works without it, and you can add it later in Settings.`
    : "We couldn’t find a model for these jobs on this connection. Chat still works. You can add an OpenRouter key now or later in Settings.";
}

const aboutMinutes = (minutes: number) => `about ${minutes === 1 ? "a minute" : `${minutes} minutes`}`;

/** Shown while a model's test message is out. `minutes` is the estimate the person accepted, if there was one. */
export function waitingText(sending: string, minutes?: number): string {
  return minutes ? `Waiting for the first reply. This can take ${aboutMinutes(minutes)} on this computer.` : sending;
}

/** What went wrong, and what to do about it. */
export interface Problem {
  title: string;
  /** Blank lines separate paragraphs. */
  help: string;
  /** The command that fixes it, shown right after `help`. */
  command?: string;
  /** For Linux, only if the help above didn't work: what it does, then the command. Starts folded. */
  linuxStep?: { about: string; command: string };
  /** A warning, not a failure: this model can be used anyway. */
  useAnyway?: string;
  /** With `useAnyway`: about how long its first reply takes, when it's slow. */
  minutes?: number;
}

const isPlan = (provider: string) => ["claude", "claude-setup-token", "codex", "chatgpt-app"].includes(provider);

const REFUSED_KEY: Problem = { title: "That key wasn’t accepted.", help: "Part of it may be missing. Copy the whole key and paste it again." };
export const REFUSED_CODE: Problem = { title: "Claude didn’t accept that code.", help: "Open the sign-in page again for a new one." };

/** Why saving a key failed. The server's words say whether the company was even reached. */
export function saveKeyProblem(provider: string, message: string): Problem {
  return /reach|timed? ?out|unavailable|HTTP 5\d\d|provider error|request failed|failed to fetch|NetworkError/i.test(message)
    ? { title: `We couldn’t check the key with ${connectionName(provider)}.`, help: "Wait a minute, then press Connect again. Your key is still filled in." }
    : REFUSED_KEY;
}

/** Both servers someone can run, starting with the one that normally uses this address's port. */
export function localServers(address: string): string[] {
  return /:8080\b/.test(address) ? ["llama-server", "ollama"] : ["ollama", "llama-server"];
}

/**
 * Why no local server connected, in the server's own words: it knows what this
 * computer needs. `messages` holds one per kind tried, the likeliest first.
 */
export function addressProblem(messages: string[]): Problem {
  // Asked as Ollama, a llama.cpp server only says what it is; asked as itself, it says what's wrong.
  const help = /is a llama\.cpp server/.test(messages[0]) && messages[1] ? messages[1] : messages[0];
  const paragraphs = help.split("\n\n");
  const title = "That didn’t connect.";
  // Right after the explanation, the command is the fix. After other advice, it is a last resort.
  if (paragraphs.length === 2 && paragraphs[0].endsWith(":")) return { title, help: paragraphs[0], command: paragraphs[1] };
  if (paragraphs.length < 3 || !paragraphs[paragraphs.length - 2].endsWith(":")) return { title, help };
  const [about, command] = paragraphs.splice(-2);
  return { title, help: paragraphs.join("\n\n"), linuxStep: { about: about.replace(/^Still nothing\? /, ""), command } };
}

/** Why a check connected nothing. `inUse` names the model the bots keep meanwhile, when they have one. */
export function checkProblem({ status, provider_id, detail, model_id, minutes, can_continue, small, starter }: FailedConnection, inUse?: string): Problem {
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
    const title = `${name} is running, but it has no model your bots can use.`;
    if (provider_id === "ollama") {
      return starter
        ? { title, help: `On the computer running Ollama, run this to download one (about ${starter.download}), then press Connect again:`, command: `ollama pull ${starter.model_id}` }
        : { title, help: "There isn’t enough memory available for the model we recommend. Press Change answer to connect something else." };
    }
    return local ? { title, help: "Start llama-server with a model, then press Connect again." }
      : { title: `${name} is connected, but it offers no model your bots can use.`, help: "Change your answer to use something else." };
  }
  const kept = `Your bots still use ${inUse}.`;
  if (status === "too_slow" || status === "very_small") {
    const slow = status === "too_slow";
    const time = `The first reply may take ${aboutMinutes(minutes ?? 1)} to start.`;
    if (!can_continue) {
      return { title: `${model_id} is too slow for this setup.`,
        help: `${time} Your bot could time out before then. ${inUse ? kept : small ? "Press Change answer to connect something else." : "Try a smaller model, or press Change answer to connect something else."}` };
    }
    // A larger model would be slower still, so a slow computer is only pointed online.
    const better = slow ? "An online model may work better." : "A larger model on this computer or an online model may work better.";
    // `detail` is what this very model got wrong when it was measured, if it was.
    const quality = small && ["It may get simple questions wrong or fail to complete tasks.", detail, better].filter(Boolean).join(" ");
    const rest = [
      slow && `${time} Later replies may be faster.`,
      inUse ? kept : small ? "For other ways to connect, choose Change answer." : "Choose Use it anyway or Change answer.",
    ].filter(Boolean).join(" ");
    return {
      title: small ? `${model_id} is a very small model${slow ? " and may be slow on this computer" : ""}.` : `${model_id} may be slow on this computer.`,
      help: quality ? `${quality}${slow ? "\n\n" : " "}${rest}` : rest, useAnyway: model_id, minutes,
    };
  }
  if (status === "no_room") {
    return { title: `${model_id} can’t run your bots here.`, help: `${detail ?? ""}\n\n${inUse ? kept : "You can also try a smaller model, or press Change answer to connect something else."}`.trim() };
  }
  return { title: `${name} is connected, but the test message got no answer.`, help: local
    ? "A large model can take a few minutes to load. Try again, or use a smaller one."
    : "This usually passes. Wait a minute, then try again." };
}
