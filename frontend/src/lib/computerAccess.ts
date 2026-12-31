/**
 * TASK-4073: whether bots may use the computer BawtHub runs on. A new install
 * starts with it off, and only a person turns it on. BawtHub's /api/computer-access reads and sets it; every
 * change reaches open windows as a `computer_access_changed` event.
 */

/** A bot waiting for the computer, and where it asked `userId`. */
export interface ComputerAccessRequest {
  botId: string;
  userId: string;
  /** The turn that asked: one question, however many the bot has. */
  turnId: string;
  task: string | null;
  /** The reply that asks. */
  messageId: string | null;
}

/** Names the question inside its reply, for a link's `part` (llm-bawt's card links use it too). */
export const ACCESS_PART = "computer-access";

/** What bots sign in to. Unknown parts are null. */
export interface ComputerHost {
  system: "linux" | "mac" | "windows";
  computer: string | null;
  account: string | null;
}

export interface ComputerAccess {
  allowed: boolean;
  /** A person has chosen, on or off. An older install is on without anyone having said so (TASK-4785). */
  decided: boolean;
  /** Only in the first read; a change or an event leaves it out. */
  host?: ComputerHost;
  /** Empty while bots are allowed. */
  requests: ComputerAccessRequest[];
}

/** What the route answers: the state, and whether this person may change it. */
export interface ComputerAccessView extends ComputerAccess {
  canManage: boolean;
  /** Only in the answer to a "Not now": whether it put a request off. */
  dismissed?: boolean;
}

const PATH = "/api/computer-access";

export function parseComputerAccess(raw: unknown): ComputerAccess | null {
  const value = raw as { allowed?: unknown; decided?: unknown; requests?: unknown; host?: unknown } | null;
  if (!value || typeof value !== "object" || typeof value.allowed !== "boolean" || !Array.isArray(value.requests)) return null;
  const host = parseHost(value.host);
  return { allowed: value.allowed, decided: value.decided !== false, requests: value.requests.flatMap(parseRequest), ...(host && { host }) };
}

function parseHost(raw: unknown): ComputerHost | null {
  const value = raw as Record<string, unknown> | null | undefined;
  const system = value?.system;
  if (system !== "linux" && system !== "mac" && system !== "windows") return null;
  const text = (part: unknown) => typeof part === "string" && part !== "" ? part : null;
  return { system, computer: text(value?.computer), account: text(value?.account) };
}

/** llm-bawt's row, or the one BawtHub's route already parsed. */
function parseRequest(raw: Record<string, unknown> | null): ComputerAccessRequest[] {
  const text = (...values: unknown[]) => values.find((value): value is string => typeof value === "string" && value !== "") ?? null;
  const botId = text(raw?.botId, raw?.bot_id);
  const userId = text(raw?.userId, raw?.user_id);
  const turnId = text(raw?.turnId, raw?.turn_id);
  if (!botId || !userId || !turnId) return [];
  return [{ botId, userId, turnId, task: text(raw?.task), messageId: text(raw?.messageId, raw?.message_id) }];
}

async function answer(response: Response, failed: string): Promise<ComputerAccessView> {
  const body = await response.json().catch(() => null) as { canManage?: unknown; dismissed?: unknown; error?: unknown } | null;
  const access = parseComputerAccess(body);
  if (!response.ok || !access) throw new Error(typeof body?.error === "string" ? body.error : failed);
  return { ...access, canManage: body?.canManage === true, ...(typeof body?.dismissed === "boolean" && { dismissed: body.dismissed }) };
}

export async function fetchComputerAccess(): Promise<ComputerAccessView> {
  return answer(await fetch(PATH, { cache: "no-store" }), "Couldn’t check this just now.");
}

async function send(method: "PUT" | "POST", path: string, body: unknown): Promise<ComputerAccessView> {
  return answer(await fetch(path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), "Couldn’t change that. Try again.");
}

export const setComputerAccess = (allowed: boolean) => send("PUT", PATH, { allowed });

/** "Not now" to what that turn asked this person, even if the bot has asked again for the same task since. */
export const dismissComputerRequest = (turnId: string) => send("POST", `${PATH}/dismiss`, { turnId });
