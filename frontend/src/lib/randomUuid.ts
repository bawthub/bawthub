/**
 * The one client-side UUID v4 mint (TASK-1287).
 *
 * `crypto.randomUUID()` exists only in secure contexts (HTTPS or localhost).
 * Self-hosted tenants serve plain HTTP on the LAN, where calling it directly
 * throws "crypto.randomUUID is not a function" and took down the whole app on
 * first render. `crypto.getRandomValues()` is available in every context, so
 * the fallback is still cryptographically random — these ids double as
 * idempotency keys, so Math.random is not acceptable here.
 *
 * ESLint bans `crypto.randomUUID` everywhere in src/ except this file.
 */
export function randomUuid(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = c.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
