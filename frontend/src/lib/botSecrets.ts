/**
 * TASK-2942: secrets the user gives bots. The value goes from the form
 * straight to llm-bawt's encrypted store (through the proxy, which adds the
 * admin bearer) and never into chat. Bots read it by name with
 * `bawt-secret NAME`. Only `revealBotSecret` (TASK-3871) reads a value back, for
 * the signed-in admin who tapped Show or Copy.
 */
import { api } from "@/lib/opsApi";
import { RequestError } from "@/lib/requestError";
import { emitAppEvent } from "./appEvents";

export type BotSecret = {
  name: string;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  /** What it is for (TASK-4735); null on one saved before that was asked. */
  purpose?: string | null;
  /** The bot whose chat form it was saved in. */
  asked_by?: string | null;
  /** The person who saved it. */
  added_by?: string | null;
};

/** The longest purpose the store takes. */
export const MAX_PURPOSE = 300;

export const BOT_SECRET_NAME = /^[a-z0-9][a-z0-9_.-]{0,62}$/;

export const BOT_SECRETS_QUERY_KEY = ["bot-secrets"] as const;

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
  emitAppEvent("bot-secrets:changed");
}

const expirySeconds = (expiry: ExpiryChoice) => EXPIRY_CHOICES.find((c) => c.value === expiry)?.seconds ?? null;

/** A new secret was given a name already in use. */
export class SecretNameTaken extends Error {}

/** A name made from what the secret is for: "Post release notes" becomes post-release-notes. */
export function secretNameFrom(purpose: string): string {
  const words = purpose.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  let name = "";
  for (const word of words) {
    const longer = name ? `${name}-${word}` : word.slice(0, 63);
    if (longer.length > 63) break;
    name = longer;
  }
  return name;
}

/**
 * Saves a value under a name; `about` says what it is for and which bot asked.
 * With `createOnly` a name in use throws SecretNameTaken and replaces nothing.
 */
export async function saveBotSecret(
  name: string, value: string, expiry: ExpiryChoice, about: { purpose?: string; askedBy?: string | null; createOnly?: boolean } = {},
): Promise<{ expires_at: string | null }> {
  const seconds = expirySeconds(expiry);
  const purpose = about.purpose?.trim().slice(0, MAX_PURPOSE);
  const body = {
    value,
    ...(seconds ? { expires_in_seconds: seconds } : {}),
    ...(purpose ? { purpose } : {}),
    ...(about.askedBy ? { asked_by: about.askedBy } : {}),
    ...(about.createOnly ? { create_only: true } : {}),
  };
  const result = await api<{ expires_at?: string | null }>(secretPath(name), { method: "PUT", body: JSON.stringify(body) })
    .catch((error: unknown) => {
      if (about.createOnly && error instanceof RequestError && error.status === 409) {
        throw new SecretNameTaken(`There’s already a secret named ${name}. Pick another name, or edit that one.`);
      }
      throw error;
    });
  changed();
  return { expires_at: result.expires_at ?? null };
}

/** Changes only what is given; without `expiry` the secret keeps the one it has. */
export async function editBotSecret(name: string, change: { value?: string; purpose?: string; expiry?: ExpiryChoice }): Promise<void> {
  await api(secretPath(name), {
    method: "PATCH",
    body: JSON.stringify({
      ...(change.value ? { value: change.value } : {}),
      ...(change.purpose !== undefined ? { purpose: change.purpose.trim() } : {}),
      ...(change.expiry ? { expires_in_seconds: expirySeconds(change.expiry) } : {}),
    }),
  });
  changed();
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
