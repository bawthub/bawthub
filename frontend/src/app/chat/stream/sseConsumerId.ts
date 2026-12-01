import { makeMessageId } from "../makeMessageId";

/** Window-local (not sessionStorage): tabs must never share Redis consumers. */
export function getSseConsumerId(): string {
  const key = "__bawthubSseConsumerId";
  const globalScope = window as unknown as Record<string, unknown>;
  const existing = globalScope[key];
  if (typeof existing === "string" && existing) return existing;

  // Redis consumer groups distribute events, rather than broadcasting them,
  // between consumers in the same group. Sharing across windows loses updates.
  // Keeping it on window also survives Fast Refresh without changing groups.
  const id = `window-${makeMessageId()}`;
  globalScope[key] = id;
  return id;
}
