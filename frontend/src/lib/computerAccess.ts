/**
 * TASK-4073: whether bots may use the computer BawtHub runs on. A new install
 * starts with it off. BawtHub's /api/computer-access reads and sets it; every
 * change reaches open windows as a `computer_access_changed` event.
 */

export interface ComputerAccess {
  allowed: boolean;
}

/** What the route answers: the state, and whether this person may change it. */
export interface ComputerAccessView extends ComputerAccess {
  canManage: boolean;
}

const PATH = "/api/computer-access";

export function parseComputerAccess(raw: unknown): ComputerAccess | null {
  const value = raw as { allowed?: unknown } | null;
  return value && typeof value === "object" && typeof value.allowed === "boolean" ? { allowed: value.allowed } : null;
}

async function answer(response: Response, failed: string): Promise<ComputerAccessView> {
  const body = await response.json().catch(() => null) as { canManage?: unknown; error?: unknown } | null;
  const access = parseComputerAccess(body);
  if (!response.ok || !access) throw new Error(typeof body?.error === "string" ? body.error : failed);
  return { ...access, canManage: body?.canManage === true };
}

export async function fetchComputerAccess(): Promise<ComputerAccessView> {
  return answer(await fetch(PATH, { cache: "no-store" }), "Couldn’t check this just now.");
}

export async function setComputerAccess(allowed: boolean): Promise<ComputerAccessView> {
  return answer(await fetch(PATH, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allowed }),
  }), "Couldn’t change that. Try again.");
}
