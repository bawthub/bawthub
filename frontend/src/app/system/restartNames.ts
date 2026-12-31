import type { OpsJob } from "@/lib/opsApi";

/**
 * TASK-3958: the one place that turns a restarted service into words. The
 * banner, its "back up" toast, the ops strip, the bell and a held message all
 * name it from here, saying what stops working rather than a Compose name.
 */
export type RestartTarget = {
  /** Without its article, so it also reads as "<name> restart". */
  name: string;
  /** Takes "the" in a sentence. */
  article?: boolean;
  plural?: boolean;
  /** Bot messages go through it, so none are answered while it is replaced. */
  carriesChat?: boolean;
};

const CHAT: RestartTarget = { name: "chat server (llm-bawt)", article: true, carriesChat: true };
// The bridge container also runs the Codex harness (TASK-2811).
const AGENTS: RestartTarget = { name: "Claude and Codex bots", article: true, plural: true, carriesChat: true };
const VOICE: RestartTarget = { name: "voice server (calls and dictation)", article: true };

/** By Compose service; a tenant's own service names sit beside this install's. */
const SERVICE_NAMES: Readonly<Record<string, RestartTarget>> = {
  app: CHAT,
  "claude-code-bridge": AGENTS,
  "agent-bridge": AGENTS,
  workspace: { name: "bots' workspace", article: true },
  "codex-bridge": { name: "Codex bots", article: true, plural: true },
  "local-model-bridge": { name: "local models", plural: true },
  redis: { name: "bot message relay (Redis)", article: true, carriesChat: true },
  "ops-reconciler": { name: "ops runner (restarts and releases)", article: true },
  crawl4ai: { name: "web page reader (Crawl4AI)", article: true },
  "playwright-mcp": { name: "bots' test browser (Playwright)", article: true },
  docconv: { name: "PDF converter", article: true },
  backend: VOICE,
  "voice-backend": VOICE,
  frontend: { name: "dev web app", article: true },
  "frontend-prod": { name: "web app", article: true },
  tts: { name: "text-to-speech" },
  "pocket-tts": { name: "text-to-speech (Pocket TTS)" },
  stt: { name: "speech-to-text" },
  "stt-final": { name: "speech-to-text (final pass)" },
  traefik: { name: "web router (Traefik)", article: true },
  nocodb: { name: "database viewer (NocoDB)", article: true },
};

const TARGET_ARGS = ["service", "container", "bridge", "house", "target"];

export function isRestartOperation(operation: string): boolean {
  return /^restart(-.+)?$/.test(operation.split(".").pop() ?? operation);
}

/** Any op that takes a service down to replace it: "restart-app",
 * "recreate-app", "deploy-claude-code-bridge-image". */
const REPLACES_SERVICE = /^(?:restart|recreate|deploy|rollback)(?:-|$)/;

export function replacesService(operation: string): boolean {
  return REPLACES_SERVICE.test(operation.split(".").pop() ?? operation);
}

/** What such an op replaces: the service in its args for a generic op
 * ("aux", "bridge", "house", container.restart), else the one in its slug.
 * One the map doesn't know keeps its full container name, never a bare
 * service name. */
export function restartTarget(job: Pick<OpsJob, "operation" | "args">): RestartTarget {
  const parts = job.operation.split(".");
  const kind = (parts.pop() ?? "").replace(REPLACES_SERVICE, "").replace(/-image$/, "");
  const project = parts[0] && parts[0] !== "container" ? parts[0] : "";
  const arg = TARGET_ARGS.map((key) => job.args?.[key]).find((value): value is string => typeof value === "string" && value !== "");
  const raw = arg ?? kind;
  if (!raw) return { name: "a service" };
  // Container names wrap the service: "llm-bawt-redis", "bawthub-frontend-1".
  const service = raw.replace(/^(?:llm-bawt|bawthub)-/, "").replace(/-\d+$/, "");
  const house = kind === "house" ? service.replace(/^house-/, "") : /^house-(.+)$/.exec(service)?.[1];
  if (house) return { name: `bot house ${house}` };
  if (Object.hasOwn(SERVICE_NAMES, service)) return SERVICE_NAMES[service];
  return { name: service !== raw || !project ? raw : `${project}-${raw}` };
}

/** "the chat server (llm-bawt)", "local models", "bot house h2". */
export function restartPhrase(target: RestartTarget): string {
  return target.article ? `the ${target.name}` : target.name;
}

/** "The chat server (llm-bawt) is back up." */
export function backUpMessage(target: RestartTarget): string {
  const phrase = restartPhrase(target);
  // A container name keeps its own casing.
  const known = target.article || Object.values(SERVICE_NAMES).includes(target) || target.name.startsWith("bot house ");
  return `${known ? phrase.charAt(0).toUpperCase() + phrase.slice(1) : phrase} ${target.plural ? "are" : "is"} back up.`;
}
