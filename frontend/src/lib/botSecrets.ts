/**
 * TASK-2942: secrets the user gives bots. The value goes from the form
 * straight to llm-bawt's encrypted store (through the proxy, which adds the
 * admin bearer) and never into chat. Bots read it by name with
 * `bawt-secret NAME`. Only `revealBotSecret` (TASK-3871) reads a value back, for
 * the signed-in admin who tapped Show or Copy.
 */
import { api } from "@/app/(app)/(dashboard)/tools/approvals/_lib/types";

export type BotSecret = {
  name: string;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
};

export const BOT_SECRET_NAME = /^[a-z0-9][a-z0-9_.-]{0,62}$/;

export const BOT_SECRETS_QUERY_KEY = ["bot-secrets"] as const;

/** Window event a save or delete fires, so open cards and Settings refresh. */
export const BOT_SECRETS_CHANGED = "bot-secrets:changed";

export const EXPIRY_CHOICES = [
  { value: "1h", label: "1 hour", seconds: 3600 },
  { value: "1d", label: "1 day", seconds: 86_400 },
  { value: "7d", label: "7 days", seconds: 7 * 86_400 },
  { value: "30d", label: "30 days", seconds: 30 * 86_400 },
  { value: "never", label: "Never", seconds: null },
] as const;

export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number]["value"];

export function expiryChoice(value: unknown): ExpiryChoice {
  return EXPIRY_CHOICES.some((c) => c.value === value) ? (value as ExpiryChoice) : "never";
}

export async function listBotSecrets(): Promise<BotSecret[]> {
  const body = await api<{ secrets?: BotSecret[] }>("/internal/bot-secrets");
  return Array.isArray(body.secrets) ? body.secrets : [];
}

const secretPath = (name: string) => `/internal/bot-secrets/${encodeURIComponent(name)}`;

function changed() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BOT_SECRETS_CHANGED));
}

export async function saveBotSecret(name: string, value: string, expiry: ExpiryChoice): Promise<{ expires_at: string | null }> {
  const seconds = EXPIRY_CHOICES.find((c) => c.value === expiry)?.seconds ?? null;
  const body: { value: string; expires_in_seconds?: number } = { value };
  if (seconds) body.expires_in_seconds = seconds;
  const result = await api<{ expires_at?: string | null }>(secretPath(name), { method: "PUT", body: JSON.stringify(body) });
  changed();
  return { expires_at: result.expires_at ?? null };
}

export async function deleteBotSecret(name: string): Promise<void> {
  await api(secretPath(name), { method: "DELETE" });
  changed();
}

/**
 * One value, for the person who tapped Show or Copy. The server refuses bots
 * and records each view. Keep it in component state: never a query cache,
 * storage or a log.
 */
export async function revealBotSecret(name: string, signal?: AbortSignal): Promise<string> {
  const result = await api<{ value?: unknown }>(`${secretPath(name)}/reveal`, { method: "POST", signal });
  if (typeof result.value !== "string") throw new Error("The server sent no value.");
  return result.value;
}

/** "expires in 3 h", "expires 12 Jan", "never expires". */
export function describeExpiry(expiresAt: string | null, now = Date.now()): string {
  if (!expiresAt) return "never expires";
  const at = new Date(expiresAt).getTime();
  if (!Number.isFinite(at)) return "expires";
  const left = at - now;
  if (left <= 0) return "expired";
  const minutes = Math.round(left / 60_000);
  if (minutes < 60) return `expires in ${Math.max(1, minutes)} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `expires in ${hours} h`;
  return `expires ${new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
}
