/**
 * TASK-3140: one plain line saying what each shipped check watches, keyed by
 * its seeded slug (or provider id). A check someone added themselves has no
 * line; the page then shows only its name.
 */
import { splitNumbered } from "@/app/providers/useProviders";
import type { HealthCheckResult } from "@/lib/systemHealth";

const CHECK_DESCRIPTION: Record<string, string> = {
  "bawthub.database": "Stores chats, tasks and settings for the whole app.",
  "bawthub.frontend-prod": "Serves the BawtHub app you use every day.",
  "bawthub.frontend-dev": "The test copy of the app, where changes are checked before release.",
  "bawthub.frontend-dev-api": "Answers the test copy's requests.",
  "bawthub.traefik": "Routes web addresses to the right program and handles HTTPS.",
  "backup.nightly": "Copies your chats, files and settings every night, so you can get them back.",
  "ops.health": "Watches the containers so this page can report on them.",
  "llm-bawt.app": "The bots' brain: runs every chat, memory and tool call.",
  "llm-bawt.internals": "Its own checks of memory, deliveries and the database.",
  "llm-bawt.maintenance": "Background model calls that summarise and tidy memory.",
  "llm-bawt.redis": "Passes messages between the app and the bots as they work.",
  "llm-bawt.ops-reconciler": "Carries out approved restarts, releases and other ops jobs.",
  "bridge.claude-code": "Runs the Claude agent bots.",
  "bridge.local-model": "Runs bots on a model hosted on your own machine.",
  "voice.backend": "Runs voice conversations: listening, thinking and speaking.",
  "voice.pipeline": "Checks speech-to-text and text-to-speech end to end.",
  "voice.stt": "Turns speech into text.",
  "voice.tts": "Turns replies into speech. Sleeps when idle and wakes on use.",
  "voice.pocket-tts": "A small, fast voice for spoken replies.",
  "tools.crawl4ai": "Reads web pages for the bots.",
  "tools.playwright": "A browser the bots can drive.",
};

const PROVIDER_DESCRIPTION: Record<string, string> = {
  claude: "Claude subscription the agent bots sign in with.",
  "claude-2": "A second Claude subscription.",
  "claude-setup-token": "Long-lived Claude token, used if the main sign-in fails.",
  "anthropic-api": "Pay-per-use Claude API key.",
  codex: "ChatGPT subscription used by Codex bots.",
  "chatgpt-app": "ChatGPT sign-in authorised through the app.",
  "openai-api": "Pay-per-use OpenAI API key.",
  openrouter: "One key for many hosted models.",
  ollama: "Models running on your own machine.",
  xai: "Grok models and image generation.",
  "xai-management": "Reads the xAI balance for the Limits page.",
  zai: "Z.AI's GLM models.",
  "kimi-coding": "Moonshot's Kimi coding models.",
  brave: "Web search for the bots.",
  x: "Searches posts on X.",
  "github-release": "Checks signed releases before an update installs them.",
  "github-release-dispatch": "Starts a release build on GitHub.",
  "ghcr-pull": "Downloads app images from GitHub's registry.",
  vaultwarden: "The vault where bots keep passwords you gave them.",
};

const PROVIDER_GROUP: Record<string, string> = {
  brave: "Search & news", x: "Search & news",
  "github-release": "GitHub & vault", "github-release-dispatch": "GitHub & vault", "ghcr-pull": "GitHub & vault", vaultwarden: "GitHub & vault",
};

/** Providers with model in their category, and every shipped model provider, are AI models. */
export function providerGroup(check: HealthCheckResult): string {
  const id = splitNumbered(check.provider?.id ?? check.slug.replace(/^provider\./, "")).base;
  if (PROVIDER_GROUP[id]) return PROVIDER_GROUP[id];
  if (PROVIDER_DESCRIPTION[id]) return "AI models";
  const category = check.provider?.category?.toLowerCase() ?? "";
  if (/model|llm|ai/.test(category)) return "AI models";
  if (/search|news/.test(category)) return "Search & news";
  return "Other";
}

export function checkDescription(check: HealthCheckResult): string | null {
  if (check.kind === "provider") {
    const id = splitNumbered(check.provider?.id ?? check.slug.replace(/^provider\./, "")).base;
    return check.provider?.description ?? PROVIDER_DESCRIPTION[id] ?? null;
  }
  return CHECK_DESCRIPTION[check.slug] ?? null;
}
